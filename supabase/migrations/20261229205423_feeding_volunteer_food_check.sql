-- The health observation food check lets any contributor mark an open feeding eaten,
-- including a Volunteer closing a feeding someone else recorded. For rows they did not
-- record, Volunteers may change only the consumption columns, and only while the
-- feeding is still open; every other operational row stays own-rows-only.

create policy feeding_logs_volunteer_close_open on core.feeding_logs
	for update to volunteer
	using ((select core.is_active_member()) and consumption_status is null)
	with check ((select core.is_active_member()) and consumption_status is not null);

create or replace function core.enforce_log_update_security()
	returns trigger
	language plpgsql
	security definer
	set search_path = pg_catalog, core
	as $$
declare
	actor_profile_id int;
	actor_role text;
	consumption_columns constant text[] := array[
		'consumption_status',
		'consumption_checked_at',
		'consumption_recorder_initials'
	];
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

		-- JSON access keeps this shared trigger valid on tables without consumption columns.
		if actor_role = 'volunteer'
				and old.recorded_by <> actor_profile_id
				and not (
					tg_table_name = 'feeding_logs'
					and to_jsonb(old) ->> 'consumption_status' is null
					and to_jsonb(new) ->> 'consumption_status' is not null
					and to_jsonb(new) - consumption_columns = to_jsonb(old) - consumption_columns
				) then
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
