-- Easy-Split cleanup: start fresh, keeping only the superadmin.
--
-- Deletes: every group (with its members, expenses, shares, comments and payments),
--          every reset code, and every account except the superadmin.
-- Keeps:   the superadmin account, its password, display name and theme,
--          and the app settings (sign-ups open/closed, paused).
--
-- THIS CANNOT BE UNDONE. Export any group you want to keep (in the app: ⬇️) first.
-- Run in Supabase -> SQL Editor. If anything goes wrong, nothing is deleted.

begin;

do $$
declare
  owner_name text := (select owner_username from public.app_settings where id = 1);
  owner_id   uuid := (select id from public.profiles where username = owner_name);
  n_groups int; n_users int;
begin
  if owner_id is null then
    raise exception 'Stopped: no account found for the superadmin username "%". Nothing was deleted.', owner_name;
  end if;

  delete from public.groups;                       -- members, expenses, shares, comments, payments go with it
  get diagnostics n_groups = row_count;
  delete from public.password_resets;
  delete from auth.users where id <> owner_id;     -- their profiles go with it
  get diagnostics n_users = row_count;
  update public.profiles
     set reset_fails = 0, reset_locked_until = null
   where id = owner_id;

  raise notice 'Done: deleted % group(s) and % account(s). Kept superadmin "%".', n_groups, n_users, owner_name;
end $$;

commit;

-- Check: should show only the superadmin and zero groups
select username, display_name, (select count(*) from public.groups) as groups_left from public.profiles;
