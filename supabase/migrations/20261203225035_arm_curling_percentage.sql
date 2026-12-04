alter table core.health_observations
  add column arm_curling_percent integer
    constraint health_observations_arm_curling_percent_valid check (
      arm_curling_percent is null
      or (
        arm_curling_percent in (10, 25, 50, 75, 100)
        and 'arm_curling' = any (issues)
      )
    );

comment on column core.health_observations.arm_curling_percent is
  'Percentage of arms curling during this observation; null when unknown or not applicable.';

create function core.require_arm_curling_percent()
  returns trigger
  language plpgsql
  set search_path = pg_catalog, core
  as $$
begin
  if 'arm_curling' = any (new.issues) and new.arm_curling_percent is null then
    if auth.uid() is null
        and session_user in ('postgres', 'supabase_admin')
        and new.data_source in ('import', 'paper_backfill') then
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

create trigger health_observations_require_arm_curling_percent
  before insert
  on core.health_observations
  for each row execute function core.require_arm_curling_percent();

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
  ho.arm_curling_percent
from core.health_observations ho
join core.tanks t on t.id = ho.tank_id
join core.systems s on s.id = t.system_id
join core.animals a on a.id = ho.animal_id
left join core.v_profile_names pn on pn.id = ho.recorded_by;