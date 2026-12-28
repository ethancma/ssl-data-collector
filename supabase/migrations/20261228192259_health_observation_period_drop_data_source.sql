-- Health observations record which daily round (AM or PM) they belong to, and the
-- data_source provenance column (live/import/paper_backfill) is retired everywhere.
-- Existing rows keep a null period: it was never recorded and is not inferred from time.

alter table core.health_observations
  add column observation_period text
    constraint health_observations_observation_period_check
    check (observation_period in ('AM', 'PM'));

comment on column core.health_observations.observation_period is
  'Daily round the observation belongs to (AM or PM). Null for rows saved before it was recorded.';

-- Functions stop reading or writing data_source before the column is dropped.
create or replace function core.enforce_log_insert_provenance()
	returns trigger
	language plpgsql
	security definer
	set search_path = pg_catalog, core
	as $$
declare
	actor_profile_id int;
	actor_role text;
begin
	if auth.uid() is not null then
		select profile.id, profile.role
		into actor_profile_id, actor_role
		from core.profiles as profile
		where profile.auth_user_id = auth.uid()
			and profile.status = 'active'
			and profile.role in ('admin', 'technician', 'volunteer');

		if not found then
			raise exception 'An active Admin, Technician, or Volunteer profile is required.'
				using errcode = '42501';
		end if;

		if actor_role in ('admin', 'technician')
				and core.is_history_restore(tg_table_name, to_jsonb(new)) then
			return new;
		end if;

		new.recorded_by := actor_profile_id;
		new.entered_at := statement_timestamp();
	elsif session_user not in ('postgres', 'supabase_admin') then
		raise exception 'Operational imports require a trusted database owner session.'
			using errcode = '42501';
	elsif new.recorded_by is null then
		raise exception 'Trusted operational imports must provide recorded_by.'
			using errcode = '23502';
	end if;

	return new;
end;
$$;

create or replace function core.enforce_log_update_security()
	returns trigger
	language plpgsql
	security definer
	set search_path = pg_catalog, core
	as $$
declare
	actor_profile_id int;
	actor_role text;
begin
	if new.recorded_by is distinct from old.recorded_by
			or new.entered_at is distinct from old.entered_at then
		raise exception 'Operational provenance is immutable.'
			using errcode = '23514';
	end if;

	if auth.uid() is not null then
		select profile.id, profile.role
		into actor_profile_id, actor_role
		from core.profiles as profile
		where profile.auth_user_id = auth.uid()
			and profile.status = 'active'
			and profile.role in ('admin', 'technician', 'volunteer');

		if not found then
			raise exception 'An active Admin, Technician, or Volunteer profile is required.'
				using errcode = '42501';
		end if;

		if actor_role = 'volunteer' and old.recorded_by <> actor_profile_id then
			raise exception 'Volunteers may update only their own operational rows.'
				using errcode = '42501';
		end if;
	elsif session_user not in ('postgres', 'supabase_admin') then
		raise exception 'Operational maintenance requires a trusted database owner session.'
			using errcode = '42501';
	end if;

	return new;
end;
$$;

create or replace function core.enforce_star_treatment_immutable_fields()
	returns trigger
	language plpgsql
	set search_path = pg_catalog, core
	as $$
begin
	if new.id is distinct from old.id
			or new.animal_id is distinct from old.animal_id
			or new.tank_id is distinct from old.tank_id
			or new.recorded_by is distinct from old.recorded_by
			or new.entered_at is distinct from old.entered_at then
		raise exception 'Star treatment identity and provenance are immutable.'
			using errcode = '23514';
	end if;

	return new;
end;
$$;

-- Trusted owner sessions (one-time imports) may still omit the percentage.
create or replace function core.require_arm_curling_percent()
  returns trigger
  language plpgsql
  set search_path = pg_catalog, core
  as $$
begin
  if 'arm_curling' = any (new.issues) and new.arm_curling_percent is null then
    if auth.uid() is null
        and session_user in ('postgres', 'supabase_admin') then
      return new;
    end if;
    if not core.is_history_restore(tg_table_name, to_jsonb(new)) then
      raise exception 'Select an arm-curling percentage. Reload the page if this option is not visible.'
        using errcode = '23514';
    end if;
  end if;

  return new;
end;
$$;

create or replace function core.create_star_treatment(
	p_animal_id int,
	p_tank_id int,
	p_amount numeric default null,
	p_unit text default null,
	p_concentration numeric default null,
	p_concentration_unit text default null,
	p_treatment_type text default 'probiotics',
	p_notes text default null,
	p_administered_at timestamptz default pg_catalog.now(),
	p_catalog_id int default null
)
	returns core.star_treatments
	language plpgsql
	security definer
	set search_path = pg_catalog, core
	as $$
declare
	actor_profile core.profiles%rowtype;
	animal_tank_id int;
	animal_status text;
	animal_tracking_type text;
	species_category text;
	normalized record;
	created_treatment core.star_treatments%rowtype;
begin
	select profile.*
	into actor_profile
	from core.profiles as profile
	where profile.auth_user_id = auth.uid()
		and profile.status = 'active'
		and profile.role in ('admin', 'technician', 'volunteer');

	if not found then
		raise exception 'An active Admin, Technician, or Volunteer profile is required.'
			using errcode = '42501';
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

	select animal.tank_id, animal.status, animal.tracking_type, species.category
	into animal_tank_id, animal_status, animal_tracking_type, species_category
	from core.animals as animal
	join core.species as species on species.id = animal.species_id
	where animal.id = p_animal_id
	for share of animal, species;

	if not found then
		raise exception 'The selected animal does not exist.' using errcode = '23503';
	end if;

	if animal_status <> 'active'
			or animal_tracking_type <> 'individual'
			or species_category <> 'star' then
		raise exception 'The selected animal must be an active, individually tracked star.'
			using errcode = '23514';
	end if;

	if animal_tank_id <> p_tank_id then
		raise exception 'The selected tank does not match the star''s current tank.'
			using errcode = '23514';
	end if;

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
		catalog_id
	)
	values (
		p_animal_id,
		p_tank_id,
		normalized.normalized_type,
		p_amount,
		normalized.normalized_unit,
		p_concentration,
		normalized.normalized_concentration_unit,
		normalized.normalized_notes,
		p_administered_at,
		actor_profile.id,
		p_catalog_id
	)
	returning * into created_treatment;

	return created_treatment;
end;
$$;

create or replace function core.create_star_treatment_batch(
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

-- Views must be dropped to remove a column; grants are restored below.
drop view core.v_history_events;
drop view core.v_history_daily_checks, core.v_history_feeding, core.v_history_water_quality,
  core.v_history_chemical_additions, core.v_history_health_observations,
  core.v_history_maintenance, core.v_history_star_treatments;

alter table core.daily_checks drop column data_source;
alter table core.feeding_logs drop column data_source;
alter table core.water_quality_readings drop column data_source;
alter table core.chemical_additions drop column data_source;
alter table core.health_observations drop column data_source;
alter table core.maintenance_logs drop column data_source;
alter table core.star_treatments drop column data_source;

create view core.v_history_daily_checks with (security_invoker = true) as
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

create view core.v_history_feeding with (security_invoker = true) as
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

create view core.v_history_water_quality with (security_invoker = true) as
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

create view core.v_history_chemical_additions with (security_invoker = true) as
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

create view core.v_history_health_observations with (security_invoker = true) as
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
  ho.entered_at,
  ho.notes,
  ho.severity,
  ho.issues,
  ho.has_photo,
  ho.spine_count,
  ho.arm_curling_percent,
  ho.recorder_initials,
  ho.observation_period
from core.health_observations ho
join core.tanks t on t.id = ho.tank_id
join core.systems s on s.id = t.system_id
join core.animals a on a.id = ho.animal_id
left join core.v_profile_names pn on pn.id = ho.recorded_by;

create view core.v_history_maintenance with (security_invoker = true) as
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
  m.entered_at,
  m.notes,
  m.task_type,
  m.recorder_initials
from core.maintenance_logs m
join core.systems s on s.id = m.system_id
left join core.v_profile_names pn on pn.id = m.recorded_by;

create view core.v_history_star_treatments with (security_invoker = true) as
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

create view core.v_history_events with (security_invoker = true) as
select dataset, id, occurred_at, occurred_on, system_id, system_name, tank_id, tank_name,
  animal_id, animal_name, recorded_by, recorded_by_name, entered_at, notes,
  recorder_initials
from core.v_history_daily_checks
union all
select dataset, id, occurred_at, occurred_on, system_id, system_name, tank_id, tank_name,
  animal_id, animal_name, recorded_by, recorded_by_name, entered_at, notes,
  recorder_initials
from core.v_history_feeding
union all
select dataset, id, occurred_at, occurred_on, system_id, system_name, tank_id, tank_name,
  animal_id, animal_name, recorded_by, recorded_by_name, entered_at, notes,
  recorder_initials
from core.v_history_water_quality
union all
select dataset, id, occurred_at, occurred_on, system_id, system_name, tank_id, tank_name,
  animal_id, animal_name, recorded_by, recorded_by_name, entered_at, notes,
  recorder_initials
from core.v_history_chemical_additions
union all
select dataset, id, occurred_at, occurred_on, system_id, system_name, tank_id, tank_name,
  animal_id, animal_name, recorded_by, recorded_by_name, entered_at, notes,
  recorder_initials
from core.v_history_health_observations
union all
select dataset, id, occurred_at, occurred_on, system_id, system_name, tank_id, tank_name,
  animal_id, animal_name, recorded_by, recorded_by_name, entered_at, notes,
  recorder_initials
from core.v_history_maintenance
union all
select dataset, id, occurred_at, occurred_on, system_id, system_name, tank_id, tank_name,
  animal_id, animal_name, recorded_by, recorded_by_name, entered_at, notes,
  recorder_initials
from core.v_history_star_treatments;

revoke all on
  core.v_history_daily_checks, core.v_history_feeding, core.v_history_water_quality,
  core.v_history_chemical_additions, core.v_history_health_observations,
  core.v_history_maintenance, core.v_history_star_treatments, core.v_history_events
from public, anon, authenticated, admin, technician, volunteer, viewer;

grant select on
  core.v_history_daily_checks, core.v_history_feeding, core.v_history_water_quality,
  core.v_history_chemical_additions, core.v_history_health_observations,
  core.v_history_maintenance, core.v_history_star_treatments, core.v_history_events
to admin, technician, volunteer, viewer;
