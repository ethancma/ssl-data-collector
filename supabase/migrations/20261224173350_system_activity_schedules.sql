-- Per-system weekday schedules for activities other than feeding (feeding keeps
-- core.feeding_schedules for its tank-group overrides). Due/overdue status is derived in
-- the app (lib/systems/activity-schedule.ts) from water_quality_readings.tested_at and
-- filter_change maintenance_logs.performed_at. No schedules are seeded; staff set them in
-- Settings > System schedules.

create table core.system_activity_schedules (
	id serial primary key,
	system_id integer not null references core.systems (id) on delete cascade,
	activity text not null,
	weekdays smallint[] not null,
	created_at timestamptz not null default now(),
	updated_at timestamptz not null default now(),
	constraint system_activity_schedules_activity_check
		check (activity in ('water_quality', 'filter_change')),
	constraint system_activity_schedules_weekdays_check
		check (core.is_valid_feeding_weekdays(weekdays)),
	constraint system_activity_schedules_water_quality_one_day_check
		check (activity <> 'water_quality' or pg_catalog.cardinality(weekdays) = 1),
	constraint system_activity_schedules_scope_key unique (system_id, activity)
);

create trigger system_activity_schedules_set_updated_at
	before update on core.system_activity_schedules
	for each row execute function core.set_updated_at();

comment on table core.system_activity_schedules is
	'Weekday schedule per system for weekly water-quality tests and filter swaps.';
comment on column core.system_activity_schedules.activity is
	'water_quality (exactly one weekday; any reading that Monday-Sunday week completes it) or filter_change.';
comment on column core.system_activity_schedules.weekdays is
	'ISO weekdays, 1 = Monday to 7 = Sunday; non-empty, no duplicates.';
comment on column core.system_activity_schedules.updated_at is
	'Overdue is only evaluated for days after this timestamp, so edits never create retroactive misses.';

alter table core.system_activity_schedules enable row level security;

revoke all on table core.system_activity_schedules
	from public, anon, authenticated, service_role, admin, technician, volunteer, viewer;
revoke all on sequence core.system_activity_schedules_id_seq
	from public, anon, authenticated, service_role, admin, technician, volunteer, viewer;
grant select, insert, update, delete on table core.system_activity_schedules
	to admin, technician;
grant select on table core.system_activity_schedules to volunteer, viewer;
grant usage, select on sequence core.system_activity_schedules_id_seq
	to admin, technician;

create policy "system_activity_schedules_admin_technician_select"
	on core.system_activity_schedules for select to admin, technician
	using ((select core.is_active_member()));
create policy "system_activity_schedules_admin_technician_insert"
	on core.system_activity_schedules for insert to admin, technician
	with check ((select core.is_active_member()));
create policy "system_activity_schedules_admin_technician_update"
	on core.system_activity_schedules for update to admin, technician
	using ((select core.is_active_member()))
	with check ((select core.is_active_member()));
create policy "system_activity_schedules_admin_technician_delete"
	on core.system_activity_schedules for delete to admin, technician
	using ((select core.is_active_member()));
create policy "system_activity_schedules_volunteer_viewer_select"
	on core.system_activity_schedules for select to volunteer, viewer
	using ((select core.is_active_member()));
