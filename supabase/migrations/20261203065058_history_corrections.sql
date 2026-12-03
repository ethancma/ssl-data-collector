-- History is the one place to browse and correct every dataset, Star treatments included.
-- Written to re-run safely on Dev, where an earlier draft of this version was applied.

-- History corrections save event time with the other Star-treatment fields in one
-- locked transaction. A null p_administered_at keeps the existing event time, so
-- existing callers are unchanged. Provenance stays protected by existing triggers.

drop function if exists core.update_star_treatment(
	int,
	text,
	numeric,
	text,
	numeric,
	text,
	text,
	int
);
drop function if exists core.update_star_treatment(
	int,
	text,
	numeric,
	text,
	numeric,
	text,
	text,
	int,
	timestamptz
);

create function core.update_star_treatment(
	p_treatment_id int,
	p_treatment_type text,
	p_amount numeric,
	p_unit text,
	p_concentration numeric,
	p_concentration_unit text,
	p_notes text,
	p_catalog_id int default null,
	p_administered_at timestamptz default null
)
	returns core.star_treatments
	language plpgsql
	security definer
	set search_path = pg_catalog, core
	as $$
declare
	updated_treatment core.star_treatments%rowtype;
	current_catalog_id int;
	normalized_type text;
	normalized_unit text;
	normalized_concentration_unit text;
	normalized_notes text;
	catalog_name text;
	catalog_is_active boolean;
begin
	perform 1
	from core.profiles as profile
	where profile.auth_user_id = auth.uid()
		and profile.status = 'active'
		and profile.role in ('admin', 'technician', 'volunteer');

	if not found then
		raise exception 'An active Admin, Technician, or Volunteer profile is required.'
			using errcode = '42501';
	end if;

	select treatment.catalog_id
	into current_catalog_id
	from core.star_treatments as treatment
	where treatment.id = p_treatment_id
	for update;

	if not found then
		raise exception 'Star treatment % does not exist.', p_treatment_id using errcode = 'P0002';
	end if;

	if p_catalog_id is null then
		normalized_type := core.normalize_star_treatment_type(p_treatment_type);
	else
		select catalog.name, catalog.is_active
		into catalog_name, catalog_is_active
		from core.star_treatment_catalog as catalog
		where catalog.id = p_catalog_id;

		if not found then
			raise exception 'Star treatment quick pick % does not exist.', p_catalog_id
				using errcode = '23503';
		end if;
		if not catalog_is_active and p_catalog_id is distinct from current_catalog_id then
			raise exception 'Select an active star treatment quick pick.'
				using errcode = '23514';
		end if;

		normalized_type := core.normalize_star_treatment_type(catalog_name);
	end if;

	if p_amount is null and p_concentration is null
			and normalized_type <> 'reef_dip' then
		raise exception 'Amount or concentration is required unless the treatment is Reef Dip.'
			using errcode = '23514';
	end if;

	if p_amount is null then
		normalized_unit := null;
	else
		if p_amount <= 0 then
			raise exception 'Amount must be positive.' using errcode = '23514';
		end if;
		if nullif(pg_catalog.btrim(p_unit), '') is null then
			raise exception 'Amount unit is required when amount is provided.' using errcode = '23514';
		end if;
		normalized_unit := pg_catalog.regexp_replace(
			pg_catalog.btrim(p_unit),
			'[[:space:]]+',
			' ',
			'g'
		);
		if pg_catalog.length(normalized_unit) > 50 then
			raise exception 'Amount unit must be between 1 and 50 characters.' using errcode = '23514';
		end if;
	end if;

	if p_concentration is null then
		normalized_concentration_unit := null;
	else
		if p_concentration <= 0 then
			raise exception 'Concentration must be positive.' using errcode = '23514';
		end if;
		if nullif(pg_catalog.btrim(p_concentration_unit), '') is null then
			raise exception 'Concentration unit is required when concentration is provided.'
				using errcode = '23514';
		end if;
		normalized_concentration_unit := pg_catalog.regexp_replace(
			pg_catalog.btrim(p_concentration_unit),
			'[[:space:]]+',
			' ',
			'g'
		);
		if pg_catalog.length(normalized_concentration_unit) > 50 then
			raise exception 'Concentration unit must be between 1 and 50 characters.'
				using errcode = '23514';
		end if;
	end if;

	normalized_notes := nullif(pg_catalog.btrim(p_notes), '');

	update core.star_treatments
	set treatment_type = normalized_type,
			amount = p_amount,
			unit = normalized_unit,
			concentration = p_concentration,
			concentration_unit = normalized_concentration_unit,
			notes = normalized_notes,
			catalog_id = coalesce(p_catalog_id, catalog_id),
			administered_at = coalesce(p_administered_at, administered_at)
	where id = p_treatment_id
	returning * into updated_treatment;

	return updated_treatment;
end;
$$;

revoke execute on function core.update_star_treatment(
	int,
	text,
	numeric,
	text,
	numeric,
	text,
	text,
	int,
	timestamptz
)
	from public, anon, authenticated, service_role, admin, technician, volunteer, viewer;
grant execute on function core.update_star_treatment(
	int,
	text,
	numeric,
	text,
	numeric,
	text,
	text,
	int,
	timestamptz
)
	to admin, technician, volunteer;

-- Viewers read Star treatments like every other dataset; writes stay with contributors.
grant select on core.star_treatments, core.v_history_star_treatments to viewer;
drop policy if exists "star_treatments_viewer_select" on core.star_treatments;
create policy "star_treatments_viewer_select"
	on core.star_treatments for select to viewer
	using ((select core.is_active_member()));

-- "All": shared columns of every dataset.
create or replace view core.v_history_events with (security_invoker = true) as
select dataset, id, occurred_at, occurred_on, system_id, system_name, tank_id, tank_name,
	animal_id, animal_name, recorded_by, recorded_by_name, data_source, entered_at, notes
from core.v_history_daily_checks
union all
select dataset, id, occurred_at, occurred_on, system_id, system_name, tank_id, tank_name,
	animal_id, animal_name, recorded_by, recorded_by_name, data_source, entered_at, notes
from core.v_history_feeding
union all
select dataset, id, occurred_at, occurred_on, system_id, system_name, tank_id, tank_name,
	animal_id, animal_name, recorded_by, recorded_by_name, data_source, entered_at, notes
from core.v_history_water_quality
union all
select dataset, id, occurred_at, occurred_on, system_id, system_name, tank_id, tank_name,
	animal_id, animal_name, recorded_by, recorded_by_name, data_source, entered_at, notes
from core.v_history_chemical_additions
union all
select dataset, id, occurred_at, occurred_on, system_id, system_name, tank_id, tank_name,
	animal_id, animal_name, recorded_by, recorded_by_name, data_source, entered_at, notes
from core.v_history_health_observations
union all
select dataset, id, occurred_at, occurred_on, system_id, system_name, tank_id, tank_name,
	animal_id, animal_name, recorded_by, recorded_by_name, data_source, entered_at, notes
from core.v_history_maintenance
union all
select dataset, id, occurred_at, occurred_on, system_id, system_name, tank_id, tank_name,
	animal_id, animal_name, recorded_by, recorded_by_name, data_source, entered_at, notes
from core.v_history_star_treatments;
