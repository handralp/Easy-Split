-- Easy-Split upgrade to 1.0.5: display names
-- Run this ONCE in Supabase -> SQL Editor if your database was set up with an older schema.sql.
-- It only adds things; no data is changed or deleted. Safe to run again.

-- Display name: what other people see. The username stays private (used only to sign in).
alter table public.profiles add column if not exists display_name text;
alter table public.profiles drop constraint if exists profiles_display_name_check;
alter table public.profiles add constraint profiles_display_name_check
  check (display_name is null or char_length(display_name) between 1 and 30);

grant select (id, username, display_name, theme, created_at) on public.profiles to authenticated;

-- Tidies a display name: trims, squashes spaces, drops control characters, max 30. Empty -> null.
create or replace function public.clean_display_name(p_name text)
returns text language sql immutable set search_path = public as $$
  select nullif(left(trim(regexp_replace(regexp_replace(coalesce(p_name, ''), '[[:cntrl:]]', '', 'g'), '\s+', ' ', 'g')), 30), '');
$$;

-- Creates the profile when an account is made.
-- From the app: the username comes in metadata. From the Supabase dashboard (Add user):
-- the username is the part of the email before the @, e.g. superadmin@easysplit.local -> superadmin.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  from_app boolean := coalesce(new.raw_user_meta_data ->> 'username', '') <> '';
  uname text := lower(trim(coalesce(nullif(new.raw_user_meta_data ->> 'username', ''), split_part(new.email, '@', 1))));
  dname text := public.clean_display_name(new.raw_user_meta_data ->> 'display_name');
begin
  if uname !~ '^[a-z0-9_.]{3,20}$' then
    raise exception 'Username must be 3-20 characters: letters, numbers, dot or underscore';
  end if;
  if from_app then
    if uname = (select owner_username from public.app_settings where id = 1) then
      raise exception 'That username is reserved';
    end if;
    if not coalesce((select signups_open from public.app_settings where id = 1), true) then
      raise exception 'New sign-ups are closed. Ask the app owner to open them.';
    end if;
  end if;
  insert into public.profiles (id, username, display_name) values (new.id, uname, dname);
  return new;
end $$;

create or replace function public.set_display_name(p_name text)
returns text language plpgsql volatile security definer set search_path = public as $$
declare v text := public.clean_display_name(p_name);
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  update profiles set display_name = v where id = auth.uid();
  return v;
end $$;

drop function if exists public.owner_list_users();
create or replace function public.owner_list_users()
returns table (id uuid, username text, display_name text, created_at timestamptz, groups int)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_owner() then raise exception 'Only the app owner can do this'; end if;
  return query
    select p.id, p.username, p.display_name, p.created_at, (select count(*)::int from group_members m where m.user_id = p.id)
      from profiles p order by p.username;
end $$;

revoke execute on function public.clean_display_name(text) from public, anon, authenticated;
revoke execute on function public.set_display_name(text) from public, anon;
grant execute on function public.set_display_name(text) to authenticated;
revoke execute on function public.owner_list_users() from public, anon;
grant execute on function public.owner_list_users() to authenticated;
