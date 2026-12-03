-- Every profile shows a name wherever logs say who recorded them: the name the user set
-- in Settings, else their Google name, else the part of their email before the @.

-- The name an OAuth provider (Google) puts in the login's metadata, if any.
create function core.login_display_name(p_meta jsonb)
  returns text
  language sql
  immutable
  set search_path = ''
  as $$
  select nullif(btrim(coalesce(p_meta ->> 'full_name', p_meta ->> 'name')), '');
$$;

-- A blank name (new profile, or cleared in Settings) falls back to the email prefix.
create function core.default_profile_display_name()
  returns trigger
  language plpgsql
  set search_path = ''
  as $$
begin
  new.display_name := coalesce(nullif(btrim(new.display_name), ''), split_part(new.email, '@', 1));
  return new;
end;
$$;

create trigger profiles_default_display_name
  before insert or update of display_name, email on core.profiles
  for each row execute function core.default_profile_display_name();

-- Invited logins are created before the first Google sign-in, so the Google name
-- arrives later in a metadata update. It replaces only the email-prefix default,
-- never a name the user set in Settings.
create function core.sync_login_display_name()
  returns trigger
  language plpgsql
  security definer
  set search_path = ''
  as $$
declare
  login_name text := core.login_display_name(new.raw_user_meta_data);
begin
  if login_name is not null then
    update core.profiles
    set display_name = login_name
    where auth_user_id = new.id
      and display_name = split_part(email, '@', 1);
  end if;
  return new;
end;
$$;

create trigger on_auth_user_metadata_updated
  after update of raw_user_meta_data on auth.users
  for each row
  when (new.raw_user_meta_data is distinct from old.raw_user_meta_data)
  execute function core.sync_login_display_name();

revoke all on function core.sync_login_display_name() from public, anon, authenticated;

-- Existing profiles without a name: Google name if known, else the email prefix
-- (applied by profiles_default_display_name).
update core.profiles p
set display_name = core.login_display_name(u.raw_user_meta_data)
from auth.users u
where u.id = p.auth_user_id
  and nullif(btrim(p.display_name), '') is null;
