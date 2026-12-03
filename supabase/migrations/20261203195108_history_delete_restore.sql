-- Admins and Technicians delete History records and restore them from the delete audit.
-- Deletes stay hard deletes; core.operational_log_audit already keeps each deleted row.

-- A restored row keeps its original recorder and entry time. The bypass is self-checking:
-- it applies only to an Admin or Technician re-inserting an id whose DELETE audit has the
-- same provenance, so it can't be used to backdate or reattribute new rows.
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

		if actor_role in ('admin', 'technician') and exists (
			select 1
			from core.operational_log_audit as audit
			where audit.table_schema = tg_table_schema
				and audit.table_name = tg_table_name
				and audit.row_id = new.id
				and audit.action = 'DELETE'
				and (audit.old_values ->> 'recorded_by')::int is not distinct from new.recorded_by
				and (audit.old_values ->> 'entered_at')::timestamptz
					is not distinct from new.entered_at
				and audit.old_values ->> 'data_source' is not distinct from new.data_source
		) then
			return new;
		end if;

		new.recorded_by := actor_profile_id;
		new.entered_at := statement_timestamp();
		new.data_source := 'live';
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

create or replace function core.require_admin_or_technician()
	returns void
	language plpgsql
	stable
	security definer
	set search_path = pg_catalog, core
	as $$
begin
	perform 1
	from core.profiles as profile
	where profile.auth_user_id = auth.uid()
		and profile.status = 'active'
		and profile.role in ('admin', 'technician');

	if not found then
		raise exception 'An active Admin or Technician profile is required.'
			using errcode = '42501';
	end if;
end;
$$;

create or replace function core.history_record_table_is_valid(p_table text)
	returns boolean
	language sql
	immutable
	set search_path = pg_catalog
	as $$
	select p_table in (
		'daily_checks',
		'water_quality_readings',
		'chemical_additions',
		'health_observations',
		'feeding_logs',
		'maintenance_logs',
		'star_treatments'
	);
$$;

-- Returns the ids actually deleted; ids that no longer exist are skipped.
create or replace function core.delete_history_records(p_table text, p_ids int[])
	returns int[]
	language plpgsql
	security definer
	set search_path = pg_catalog, core
	as $$
declare
	deleted_ids int[];
begin
	perform core.require_admin_or_technician();

	if not core.history_record_table_is_valid(p_table) then
		raise exception 'Unknown History dataset %.', p_table using errcode = '22023';
	end if;

	execute format(
		'with deleted as (delete from core.%I where id = any($1) returning id) '
			'select coalesce(array_agg(id order by id), ''{}'') from deleted',
		p_table
	)
	into deleted_ids
	using p_ids;

	return deleted_ids;
end;
$$;

create or replace function core.restore_deleted_record(p_table text, p_row_id int)
	returns void
	language plpgsql
	security definer
	set search_path = pg_catalog, core
	as $$
declare
	snapshot jsonb;
	already_exists boolean;
begin
	perform core.require_admin_or_technician();

	if not core.history_record_table_is_valid(p_table) then
		raise exception 'Unknown History dataset %.', p_table using errcode = '22023';
	end if;

	execute format('select exists (select 1 from core.%I where id = $1)', p_table)
	into already_exists
	using p_row_id;
	if already_exists then
		raise exception 'This record has already been restored.' using errcode = '23505';
	end if;

	select audit.old_values
	into snapshot
	from core.operational_log_audit as audit
	where audit.table_schema = 'core'
		and audit.table_name = p_table
		and audit.row_id = p_row_id
		and audit.action = 'DELETE'
	order by audit.occurred_at desc, audit.id desc
	limit 1;

	if not found then
		raise exception 'No deleted record % was found.', p_row_id using errcode = 'P0002';
	end if;

	execute format(
		'insert into core.%I select * from jsonb_populate_record(null::core.%I, $1)',
		p_table,
		p_table
	)
	using snapshot;
end;
$$;

create index if not exists operational_log_audit_deletes_idx
	on core.operational_log_audit (occurred_at desc)
	where action = 'DELETE';

-- Latest delete per record that has not been restored, newest first.
create or replace function core.list_deleted_records(p_limit int default 200)
	returns table (
		dataset text,
		row_id int,
		deleted_at timestamptz,
		deleted_by_name text,
		occurred_at timestamptz,
		system_name text,
		tank_name text,
		animal_name text,
		detail text
	)
	language plpgsql
	stable
	security definer
	set search_path = pg_catalog, core
	as $$
begin
	perform core.require_admin_or_technician();

	return query
	with latest_delete as (
		select distinct on (audit.table_name, audit.row_id)
			audit.table_name,
			audit.row_id,
			audit.occurred_at,
			audit.actor_profile_id,
			audit.old_values
		from core.operational_log_audit as audit
		where audit.action = 'DELETE'
			and audit.table_schema = 'core'
			and core.history_record_table_is_valid(audit.table_name)
		order by audit.table_name, audit.row_id, audit.occurred_at desc, audit.id desc
	)
	select
		deleted.table_name,
		deleted.row_id,
		deleted.occurred_at,
		actor.display_name,
		coalesce(
			deleted.old_values ->> 'checked_at',
			deleted.old_values ->> 'tested_at',
			deleted.old_values ->> 'added_at',
			deleted.old_values ->> 'observed_at',
			deleted.old_values ->> 'fed_at',
			deleted.old_values ->> 'performed_at',
			deleted.old_values ->> 'administered_at'
		)::timestamptz,
		coalesce(direct_system.name, tank_system.name),
		tank.name,
		animal.name,
		case deleted.table_name
			when 'daily_checks' then deleted.old_values ->> 'check_type'
			when 'chemical_additions' then deleted.old_values ->> 'chemical_name'
			when 'maintenance_logs' then deleted.old_values ->> 'task_type'
			when 'star_treatments' then deleted.old_values ->> 'treatment_type'
			when 'feeding_logs' then food.name
		end
	from latest_delete as deleted
	left join core.profiles as actor on actor.id = deleted.actor_profile_id
	left join core.systems as direct_system
		on direct_system.id = (deleted.old_values ->> 'system_id')::int
	left join core.tanks as tank on tank.id = (deleted.old_values ->> 'tank_id')::int
	left join core.systems as tank_system on tank_system.id = tank.system_id
	left join core.animals as animal on animal.id = (deleted.old_values ->> 'animal_id')::int
	left join core.food_catalog as food
		on food.id = (deleted.old_values ->> 'food_catalog_id')::int
	where not exists (select 1 from core.daily_checks as t where deleted.table_name = 'daily_checks' and t.id = deleted.row_id)
		and not exists (select 1 from core.water_quality_readings as t where deleted.table_name = 'water_quality_readings' and t.id = deleted.row_id)
		and not exists (select 1 from core.chemical_additions as t where deleted.table_name = 'chemical_additions' and t.id = deleted.row_id)
		and not exists (select 1 from core.health_observations as t where deleted.table_name = 'health_observations' and t.id = deleted.row_id)
		and not exists (select 1 from core.feeding_logs as t where deleted.table_name = 'feeding_logs' and t.id = deleted.row_id)
		and not exists (select 1 from core.maintenance_logs as t where deleted.table_name = 'maintenance_logs' and t.id = deleted.row_id)
		and not exists (select 1 from core.star_treatments as t where deleted.table_name = 'star_treatments' and t.id = deleted.row_id)
	order by deleted.occurred_at desc, deleted.table_name, deleted.row_id
	limit greatest(1, least(coalesce(p_limit, 200), 500));
end;
$$;

revoke execute on function core.require_admin_or_technician()
	from public, anon, authenticated, service_role, admin, technician, volunteer, viewer;
revoke execute on function core.history_record_table_is_valid(text)
	from public, anon, authenticated, service_role, admin, technician, volunteer, viewer;
revoke execute on function core.delete_history_records(text, int[])
	from public, anon, authenticated, service_role, admin, technician, volunteer, viewer;
revoke execute on function core.restore_deleted_record(text, int)
	from public, anon, authenticated, service_role, admin, technician, volunteer, viewer;
revoke execute on function core.list_deleted_records(int)
	from public, anon, authenticated, service_role, admin, technician, volunteer, viewer;

grant execute on function core.delete_history_records(text, int[]) to admin, technician;
grant execute on function core.restore_deleted_record(text, int) to admin, technician;
grant execute on function core.list_deleted_records(int) to admin, technician;
