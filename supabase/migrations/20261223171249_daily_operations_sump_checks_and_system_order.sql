alter table core.systems
  add column daily_operations_order integer check (daily_operations_order > 0);

comment on column core.systems.daily_operations_order is
  'Daily Operations display position. Unranked systems follow ranked systems.';

update core.systems as s
set daily_operations_order = ranks.position
from (values
  ('header', 1),
  ('nursery', 2),
  ('indoor-quarantine', 3),
  ('wholey', 4),
  ('graham', 5),
  ('larval', 6),
  ('yum-yum', 7),
  ('snack-shack', 8),
  ('outdoor-quarantine', 9)
) as ranks(slug, position)
where s.slug = ranks.slug;

-- Optional initials typed on Daily Operations forms. They tell apart people sharing one
-- login; recorded_by stays the signed-in account and remains the audit and permission key.
do $$
declare
  target_table text;
begin
  foreach target_table in array array[
    'daily_checks',
    'water_quality_readings',
    'chemical_additions',
    'health_observations',
    'feeding_logs',
    'maintenance_logs',
    'star_treatments'
  ]
  loop
    execute format(
      'alter table core.%I add column recorder_initials text '
        'constraint %I check (recorder_initials ~ ''^[A-Za-z]{1,8}$'')',
      target_table,
      target_table || '_recorder_initials_check'
    );
    execute format(
      'comment on column core.%I.recorder_initials is %L',
      target_table,
      'Optional initials entered with the record (1-8 letters, case preserved). Null means not entered.'
    );
  end loop;
end;
$$;

alter table core.feeding_logs
  add column consumption_recorder_initials text
    constraint feeding_logs_consumption_recorder_initials_check
    check (consumption_recorder_initials ~ '^[A-Za-z]{1,8}$');

comment on column core.feeding_logs.consumption_recorder_initials is
  'Optional initials entered with the PM consumption follow-up. Does not change who logged the feeding.';

alter table core.daily_checks add column sump_level_checked boolean;

comment on column core.daily_checks.sump_level_checked is
  'Whether the sump level was inspected, not whether it was OK. Null means not recorded.';

create or replace view core.v_history_daily_checks with (security_invoker = true) as
select
  'daily_check'::text as dataset,
  dc.id,
  dc.checked_at as occurred_at,
  (dc.checked_at at time zone 'America/Los_Angeles')::date as occurred_on,
  s.id as system_id,
  s.name as system_name,
  null::int as tank_id,
  null::text as tank_name,
  null::int as animal_id,
  null::text as animal_name,
  dc.recorded_by,
  pn.display_name as recorded_by_name,
  dc.data_source,
  dc.entered_at,
  dc.notes,
  dc.check_type,
  dc.water_running,
  dc.temperature,
  dc.sump_level_checked,
  dc.recorder_initials
from core.daily_checks dc
join core.systems s on s.id = dc.system_id
left join core.v_profile_names pn on pn.id = dc.recorded_by;

-- Batch RPCs gain a trailing optional p_recorder_initials; the signature change needs drop + create.
drop function core.create_feeding_batch(
	uuid, int, int[], int[], timestamptz, int, int, int, numeric, text
);
drop function core.create_star_treatment_batch(
	uuid, int, int[], int[], timestamptz, int, int, numeric, text, numeric, text, text, text, int
);

create function core.create_feeding_batch(
	p_request_id uuid,
	p_system_id int,
	p_included_animal_ids int[],
	p_excluded_animal_ids int[],
	p_fed_at timestamptz,
	p_food_catalog_id int,
	p_tank_id int default null,
	p_animal_id int default null,
	p_amount_value numeric default null,
	p_notes text default null,
	p_recorder_initials text default null
)
	returns jsonb
	language plpgsql
	security definer
	set search_path = pg_catalog, core
	as $$
declare
	request_payload jsonb;
	batch record;
	created_count int;
	created_records jsonb;
	batch_result jsonb;
begin
	if p_food_catalog_id is null then
		raise exception 'Select an active food quick pick.' using errcode = '23514';
	end if;

	request_payload := pg_catalog.jsonb_build_object(
		'fed_at',
		pg_catalog.to_char(p_fed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
		'food_catalog_id', p_food_catalog_id,
		'amount_value', p_amount_value,
		'notes', nullif(pg_catalog.btrim(p_notes), '')
	)
	-- Omitted when blank so request IDs saved before initials existed still replay.
	|| case when nullif(pg_catalog.btrim(p_recorder_initials), '') is null then '{}'::jsonb
		else pg_catalog.jsonb_build_object('recorder_initials', nullif(pg_catalog.btrim(p_recorder_initials), '')) end;

	select * into batch
	from core.begin_operational_batch(
		'feeding',
		p_request_id,
		p_system_id,
		p_tank_id,
		p_animal_id,
		p_included_animal_ids,
		p_excluded_animal_ids,
		request_payload
	);

	if batch.replayed_result is not null then
		return batch.replayed_result;
	end if;

	if p_fed_at is null then
		raise exception 'Fed time is required.' using errcode = '23502';
	end if;

	-- 8. Food and amount rules run per row in the existing insert trigger.
	with inserted as (
		insert into core.feeding_logs (
			fed_at,
			animal_id,
			tank_id,
			food_catalog_id,
			amount_value,
			notes,
			recorder_initials
		)
		select
			p_fed_at,
			animal.id,
			animal.tank_id,
			p_food_catalog_id,
			p_amount_value,
			nullif(pg_catalog.btrim(p_notes), ''),
			nullif(pg_catalog.btrim(p_recorder_initials), '')
		from core.animals as animal
		where animal.id = any (batch.sorted_included_ids)
		order by animal.id
		returning id, animal_id, tank_id
	)
	select
		pg_catalog.count(*)::int,
		coalesce(
			pg_catalog.jsonb_agg(
				pg_catalog.jsonb_build_object(
					'id', inserted.id,
					'animal_id', inserted.animal_id,
					'tank_id', inserted.tank_id
				)
				order by inserted.animal_id
			),
			'[]'::jsonb
		)
	into created_count, created_records
	from inserted;

	batch_result := pg_catalog.jsonb_build_object(
		'request_id', p_request_id,
		'replayed', false,
		'created_count', created_count,
		'excluded_animal_ids', pg_catalog.to_jsonb(batch.sorted_excluded_ids),
		'records', created_records
	);

	-- 9. Ledger row in the same transaction.
	insert into core.operational_batch_requests (
		request_id,
		operation,
		scope_system_id,
		scope_tank_id,
		scope_animal_id,
		payload,
		included_animal_ids,
		excluded_animal_ids,
		actor_profile_id,
		result
	)
	values (
		p_request_id,
		'feeding',
		p_system_id,
		p_tank_id,
		p_animal_id,
		request_payload,
		batch.sorted_included_ids,
		batch.sorted_excluded_ids,
		batch.batch_actor_profile_id,
		batch_result
	);

	return batch_result;
end;
$$;

create function core.create_star_treatment_batch(
	p_request_id uuid,
	p_system_id int,
	p_included_animal_ids int[],
	p_excluded_animal_ids int[],
	p_administered_at timestamptz,
	p_tank_id int default null,
	p_animal_id int default null,
	p_amount numeric default null,
	p_unit text default null,
	p_concentration numeric default null,
	p_concentration_unit text default null,
	p_treatment_type text default 'probiotics',
	p_notes text default null,
	p_catalog_id int default null,
	p_recorder_initials text default null
)
	returns jsonb
	language plpgsql
	security definer
	set search_path = pg_catalog, core
	as $$
declare
	request_payload jsonb;
	batch record;
	normalized record;
	created_count int;
	created_records jsonb;
	batch_result jsonb;
begin
	request_payload := pg_catalog.jsonb_build_object(
		'administered_at',
		pg_catalog.to_char(
			p_administered_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'
		),
		'catalog_id', p_catalog_id,
		'treatment_type', nullif(
			pg_catalog.regexp_replace(pg_catalog.btrim(p_treatment_type), '[[:space:]]+', ' ', 'g'),
			''
		),
		'amount', p_amount,
		'unit', case when p_amount is not null then nullif(
			pg_catalog.regexp_replace(pg_catalog.btrim(p_unit), '[[:space:]]+', ' ', 'g'),
			''
		) end,
		'concentration', p_concentration,
		'concentration_unit', case when p_concentration is not null then nullif(
			pg_catalog.regexp_replace(
				pg_catalog.btrim(p_concentration_unit), '[[:space:]]+', ' ', 'g'
			),
			''
		) end,
		'notes', nullif(pg_catalog.btrim(p_notes), '')
	)
	-- Omitted when blank so request IDs saved before initials existed still replay.
	|| case when nullif(pg_catalog.btrim(p_recorder_initials), '') is null then '{}'::jsonb
		else pg_catalog.jsonb_build_object('recorder_initials', nullif(pg_catalog.btrim(p_recorder_initials), '')) end;

	select * into batch
	from core.begin_operational_batch(
		'star_treatment',
		p_request_id,
		p_system_id,
		p_tank_id,
		p_animal_id,
		p_included_animal_ids,
		p_excluded_animal_ids,
		request_payload
	);

	if batch.replayed_result is not null then
		return batch.replayed_result;
	end if;

	select * into normalized
	from core.normalize_star_treatment_input(
		p_administered_at,
		p_treatment_type,
		p_catalog_id,
		p_amount,
		p_unit,
		p_concentration,
		p_concentration_unit,
		p_notes
	);

	-- 8. One set-based insert; each row snapshots the animal's current tank.
	with inserted as (
		insert into core.star_treatments (
			animal_id,
			tank_id,
			treatment_type,
			amount,
			unit,
			concentration,
			concentration_unit,
			notes,
			administered_at,
			recorded_by,
			data_source,
			catalog_id,
			recorder_initials
		)
		select
			animal.id,
			animal.tank_id,
			normalized.normalized_type,
			p_amount,
			normalized.normalized_unit,
			p_concentration,
			normalized.normalized_concentration_unit,
			normalized.normalized_notes,
			p_administered_at,
			batch.batch_actor_profile_id,
			'live',
			p_catalog_id,
			nullif(pg_catalog.btrim(p_recorder_initials), '')
		from core.animals as animal
		where animal.id = any (batch.sorted_included_ids)
		order by animal.id
		returning id, animal_id, tank_id
	)
	select
		pg_catalog.count(*)::int,
		coalesce(
			pg_catalog.jsonb_agg(
				pg_catalog.jsonb_build_object(
					'id', inserted.id,
					'animal_id', inserted.animal_id,
					'tank_id', inserted.tank_id
				)
				order by inserted.animal_id
			),
			'[]'::jsonb
		)
	into created_count, created_records
	from inserted;

	batch_result := pg_catalog.jsonb_build_object(
		'request_id', p_request_id,
		'replayed', false,
		'created_count', created_count,
		'excluded_animal_ids', pg_catalog.to_jsonb(batch.sorted_excluded_ids),
		'records', created_records
	);

	-- 9. Ledger row in the same transaction.
	insert into core.operational_batch_requests (
		request_id,
		operation,
		scope_system_id,
		scope_tank_id,
		scope_animal_id,
		payload,
		included_animal_ids,
		excluded_animal_ids,
		actor_profile_id,
		result
	)
	values (
		p_request_id,
		'star_treatment',
		p_system_id,
		p_tank_id,
		p_animal_id,
		request_payload,
		batch.sorted_included_ids,
		batch.sorted_excluded_ids,
		batch.batch_actor_profile_id,
		batch_result
	);

	return batch_result;
end;
$$;

comment on function core.create_feeding_batch(
	uuid, int, int[], int[], timestamptz, int, int, int, numeric, text, text
) is
	'Creates one catalog-backed feeding_logs row per included active animal in the requested scope, with optional recorder initials. Retrying a request ID replays its stored result.';
comment on function core.create_star_treatment_batch(
	uuid, int, int[], int[], timestamptz, int, int, numeric, text, numeric, text, text, text, int, text
) is
	'Creates one star_treatments row per included active, individually tracked star in the system/tank/animal scope, with optional recorder initials. Retrying a request ID replays its stored result. Errors: SSL01 STALE_PREVIEW, SSL02 REQUEST_ID_CONFLICT, SSL03 NO_ELIGIBLE_ANIMALS.';

revoke execute on function
	core.create_feeding_batch(
		uuid, int, int[], int[], timestamptz, int, int, int, numeric, text, text
	),
	core.create_star_treatment_batch(
		uuid, int, int[], int[], timestamptz, int, int, numeric, text, numeric, text, text, text, int, text
	)
from public, anon, authenticated, service_role, admin, technician, volunteer, viewer;
grant execute on function
	core.create_feeding_batch(
		uuid, int, int[], int[], timestamptz, int, int, int, numeric, text, text
	),
	core.create_star_treatment_batch(
		uuid, int, int[], int[], timestamptz, int, int, numeric, text, numeric, text, text, text, int, text
	)
to admin, technician, volunteer;

-- History views: initials are appended so existing column positions stay put.
create or replace view core.v_history_feeding with (security_invoker = true) as
select
  'feeding'::text as dataset,
  fl.id,
  fl.fed_at as occurred_at,
  (fl.fed_at at time zone 'America/Los_Angeles')::date as occurred_on,
  s.id as system_id,
  s.name as system_name,
  t.id as tank_id,
  t.name as tank_name,
  a.id as animal_id,
  a.name as animal_name,
  fl.recorded_by,
  pn.display_name as recorded_by_name,
  fl.data_source,
  fl.entered_at,
  fl.notes,
  fc.name as food_name,
  fl.amount_value,
  fc.default_unit as amount_unit,
  fl.consumption_status,
  fl.consumption_checked_at,
  fl.recorder_initials,
  fl.consumption_recorder_initials
from core.feeding_logs fl
join core.tanks t on t.id = fl.tank_id
join core.systems s on s.id = t.system_id
join core.animals a on a.id = fl.animal_id
join core.food_catalog fc on fc.id = fl.food_catalog_id
left join core.v_profile_names pn on pn.id = fl.recorded_by;

create or replace view core.v_history_water_quality with (security_invoker = true) as
select
  'water_quality'::text as dataset,
  w.id,
  w.tested_at as occurred_at,
  (w.tested_at at time zone 'America/Los_Angeles')::date as occurred_on,
  s.id as system_id,
  s.name as system_name,
  null::int as tank_id,
  null::text as tank_name,
  null::int as animal_id,
  null::text as animal_name,
  w.recorded_by,
  pn.display_name as recorded_by_name,
  w.data_source,
  w.entered_at,
  w.notes,
  w.ph_source,
  w.ph,
  w.magnesium,
  w.ammonia,
  w.alkalinity,
  w.calcium,
  w.phosphate,
  w.salinity,
  w.nitrate,
  w.nitrite,
  (
    select coalesce(array_agg(k.parameter_key order by k.parameter_key), '{}'::text[])
    from (select to_jsonb(w) as doc) r
    cross join (select distinct parameter_key from core.water_quality_target_ranges) k
    cross join lateral (
      select case when jsonb_typeof(r.doc -> k.parameter_key) = 'number'
        then (r.doc ->> k.parameter_key)::numeric end as value
    ) v
    join lateral (
      select t.min_value, t.max_value
      from core.water_quality_target_ranges t
      where t.parameter_key = k.parameter_key
        and (t.system_id = w.system_id or t.system_id is null)
      order by t.system_id nulls last
      limit 1
    ) tr on true
    where (tr.min_value is not null and v.value < tr.min_value)
      or (tr.max_value is not null and v.value > tr.max_value)
  ) as out_of_range,
  w.recorder_initials
from core.water_quality_readings w
join core.systems s on s.id = w.system_id
left join core.v_profile_names pn on pn.id = w.recorded_by;

create or replace view core.v_history_chemical_additions with (security_invoker = true) as
select
  'chemical_addition'::text as dataset,
  ca.id,
  ca.added_at as occurred_at,
  (ca.added_at at time zone 'America/Los_Angeles')::date as occurred_on,
  s.id as system_id,
  s.name as system_name,
  null::int as tank_id,
  null::text as tank_name,
  null::int as animal_id,
  null::text as animal_name,
  ca.recorded_by,
  pn.display_name as recorded_by_name,
  ca.data_source,
  ca.entered_at,
  null::text as notes,
  ca.chemical_name,
  ca.amount,
  ca.unit,
  ca.reason,
  core.normalize_quick_pick_key(ca.chemical_name) as chemical_name_key,
  ca.recorder_initials
from core.chemical_additions ca
join core.systems s on s.id = ca.system_id
left join core.v_profile_names pn on pn.id = ca.recorded_by;

create or replace view core.v_history_health_observations with (security_invoker = true) as
select
  'health_observation'::text as dataset,
  ho.id,
  ho.observed_at as occurred_at,
  (ho.observed_at at time zone 'America/Los_Angeles')::date as occurred_on,
  s.id as system_id,
  s.name as system_name,
  t.id as tank_id,
  t.name as tank_name,
  a.id as animal_id,
  a.name as animal_name,
  ho.recorded_by,
  pn.display_name as recorded_by_name,
  ho.data_source,
  ho.entered_at,
  ho.notes,
  ho.severity,
  ho.issues,
  ho.has_photo,
  ho.spine_count,
  ho.arm_curling_percent,
  ho.recorder_initials
from core.health_observations ho
join core.tanks t on t.id = ho.tank_id
join core.systems s on s.id = t.system_id
join core.animals a on a.id = ho.animal_id
left join core.v_profile_names pn on pn.id = ho.recorded_by;

create or replace view core.v_history_maintenance with (security_invoker = true) as
select
  'maintenance'::text as dataset,
  m.id,
  m.performed_at as occurred_at,
  (m.performed_at at time zone 'America/Los_Angeles')::date as occurred_on,
  s.id as system_id,
  s.name as system_name,
  null::int as tank_id,
  null::text as tank_name,
  null::int as animal_id,
  null::text as animal_name,
  m.recorded_by,
  pn.display_name as recorded_by_name,
  m.data_source,
  m.entered_at,
  m.notes,
  m.task_type,
  m.recorder_initials
from core.maintenance_logs m
join core.systems s on s.id = m.system_id
left join core.v_profile_names pn on pn.id = m.recorded_by;

create or replace view core.v_history_star_treatments with (security_invoker = true) as
select
  'star_treatment'::text as dataset,
  st.id,
  st.administered_at as occurred_at,
  (st.administered_at at time zone 'America/Los_Angeles')::date as occurred_on,
  s.id as system_id,
  s.name as system_name,
  t.id as tank_id,
  t.name as tank_name,
  a.id as animal_id,
  a.name as animal_name,
  st.recorded_by,
  pn.display_name as recorded_by_name,
  st.data_source,
  st.entered_at,
  st.notes,
  st.treatment_type,
  st.amount,
  st.unit,
  st.concentration,
  st.concentration_unit,
  core.normalize_quick_pick_key(st.treatment_type) as treatment_type_key,
  st.recorder_initials
from core.star_treatments st
join core.tanks t on t.id = st.tank_id
join core.systems s on s.id = t.system_id
join core.animals a on a.id = st.animal_id
left join core.v_profile_names pn on pn.id = st.recorded_by;

create or replace view core.v_history_events with (security_invoker = true) as
select dataset, id, occurred_at, occurred_on, system_id, system_name, tank_id, tank_name,
  animal_id, animal_name, recorded_by, recorded_by_name, data_source, entered_at, notes,
  recorder_initials
from core.v_history_daily_checks
union all
select dataset, id, occurred_at, occurred_on, system_id, system_name, tank_id, tank_name,
  animal_id, animal_name, recorded_by, recorded_by_name, data_source, entered_at, notes,
  recorder_initials
from core.v_history_feeding
union all
select dataset, id, occurred_at, occurred_on, system_id, system_name, tank_id, tank_name,
  animal_id, animal_name, recorded_by, recorded_by_name, data_source, entered_at, notes,
  recorder_initials
from core.v_history_water_quality
union all
select dataset, id, occurred_at, occurred_on, system_id, system_name, tank_id, tank_name,
  animal_id, animal_name, recorded_by, recorded_by_name, data_source, entered_at, notes,
  recorder_initials
from core.v_history_chemical_additions
union all
select dataset, id, occurred_at, occurred_on, system_id, system_name, tank_id, tank_name,
  animal_id, animal_name, recorded_by, recorded_by_name, data_source, entered_at, notes,
  recorder_initials
from core.v_history_health_observations
union all
select dataset, id, occurred_at, occurred_on, system_id, system_name, tank_id, tank_name,
  animal_id, animal_name, recorded_by, recorded_by_name, data_source, entered_at, notes,
  recorder_initials
from core.v_history_maintenance
union all
select dataset, id, occurred_at, occurred_on, system_id, system_name, tank_id, tank_name,
  animal_id, animal_name, recorded_by, recorded_by_name, data_source, entered_at, notes,
  recorder_initials
from core.v_history_star_treatments;
