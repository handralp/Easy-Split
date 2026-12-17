-- Easy-Split upgrade to 1.9: placeholder members (people who haven't joined yet).
-- Also removes "add by username" from 1.8.
-- Run this ONCE in Supabase -> SQL Editor, before you push the 1.9 files. Safe to run again.
-- Your data is kept.

drop function if exists public.admin_add_member(uuid, text);

-- Placeholder members (1.9): people who haven't joined yet. An admin adds them by name, includes them in
-- splits, and later links them to the real account. A placeholder is a profile with no login.
do $$
declare c text;
begin
  for c in select conname from pg_constraint
            where conrelid = 'public.profiles'::regclass and contype = 'f' and confrelid = 'auth.users'::regclass loop
    execute format('alter table public.profiles drop constraint %I', c);
  end loop;
end $$;
alter table public.profiles add column if not exists placeholder_group uuid references public.groups(id) on delete cascade;
alter table public.profiles drop constraint if exists profiles_username_check;
alter table public.profiles drop constraint if exists profiles_username_kind_check;
alter table public.profiles add constraint profiles_username_kind_check check (
  (placeholder_group is null and username ~ '^[a-z0-9_.]{3,20}$')
  or (placeholder_group is not null and username ~ '^~[a-f0-9]{16}$'));

-- Removing an account also removes its profile (this used to be a foreign key).
create or replace function public.handle_deleted_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  delete from public.password_resets where user_id = old.id;
  delete from public.profiles where id = old.id;
  return old;
end $$;
drop trigger if exists on_auth_user_deleted on auth.users;
create trigger on_auth_user_deleted after delete on auth.users
  for each row execute function public.handle_deleted_user();

grant select (id, username, display_name, theme, created_at, placeholder_group) on public.profiles to authenticated;

create or replace function public.owner_list_users()
returns table (id uuid, username text, display_name text, created_at timestamptz, groups int)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_owner() then raise exception 'Only the app owner can do this'; end if;
  return query
    select p.id, p.username, p.display_name, p.created_at, (select count(*)::int from group_members m where m.user_id = p.id)
      from profiles p where p.placeholder_group is null order by p.username;
end $$;

create or replace function public.admin_issue_reset_code(p_group uuid, p_user uuid)
returns text language plpgsql volatile security definer set search_path = public, extensions as $$
declare code text;
begin
  if not public.is_admin(p_group) then raise exception 'Only a group admin can do this'; end if;
  if not exists (select 1 from group_members where group_id = p_group and user_id = p_user) then
    raise exception 'That person is not in this group';
  end if;
  if p_user = auth.uid() then raise exception 'Use Settings to change your own password'; end if;
  if exists (select 1 from profiles where id = p_user and placeholder_group is not null) then
    raise exception 'They have not joined yet, so there is no password to reset';
  end if;
  code := public.random_code(8);
  insert into password_resets (user_id, code_hash, issued_by, expires_at)
  values (p_user, extensions.crypt(code, extensions.gen_salt('bf', 10)), auth.uid(), now() + interval '24 hours')
  on conflict (user_id) do update
    set code_hash = excluded.code_hash, issued_by = excluded.issued_by, expires_at = excluded.expires_at;
  return substr(code, 1, 4) || '-' || substr(code, 5, 4);
end $$;

create or replace function public.make_admin(p_group uuid, p_user uuid)
returns void language plpgsql volatile security definer set search_path = public as $$
begin
  if not public.is_admin(p_group) then raise exception 'Only a group admin can do this'; end if;
  if exists (select 1 from profiles where id = p_user and placeholder_group is not null) then
    raise exception 'Link them to their account first';
  end if;
  update group_members set role = 'admin' where group_id = p_group and user_id = p_user;
end $$;

create or replace function public.leave_group(p_group uuid)
returns void language plpgsql volatile security definer set search_path = public as $$
declare net bigint; others int;
begin
  if not public.is_member(p_group) then raise exception 'You are not in this group'; end if;

  net := public.member_net(p_group, auth.uid());
  if net <> 0 then
    raise exception 'Settle up first. Your balance in this group is % rupees.', to_char(net / 100.0, 'FM999999990.00');
  end if;
  if exists (select 1 from settlements where group_id = p_group and status = 'pending'
              and (from_user = auth.uid() or to_user = auth.uid())) then
    raise exception 'You have a payment waiting for confirmation. Sort it out before leaving.';
  end if;

  select count(*) into others from group_members m join profiles p on p.id = m.user_id
   where m.group_id = p_group and m.user_id <> auth.uid() and p.placeholder_group is null;
  if others = 0 then
    raise exception 'You are the last member. Delete the group instead (the data is exported first).';
  end if;

  -- keep at least one admin
  if public.is_admin(p_group)
     and not exists (select 1 from group_members where group_id = p_group and role = 'admin' and user_id <> auth.uid()) then
    update group_members set role = 'admin'
     where group_id = p_group
       and user_id = (select m.user_id from group_members m join profiles p on p.id = m.user_id
                       where m.group_id = p_group and m.user_id <> auth.uid() and p.placeholder_group is null
                       order by m.joined_at limit 1);
  end if;

  delete from group_members where group_id = p_group and user_id = auth.uid();
end $$;

create or replace function public.record_settlement(p_group uuid, p_from uuid, p_to uuid, p_amount bigint, p_note text)
returns uuid language plpgsql volatile security definer set search_path = public as $$
declare sid uuid; st text;
begin
  if not public.is_member(p_group) then raise exception 'You are not in this group'; end if;
  if auth.uid() not in (p_from, p_to) then raise exception 'You can only record payments you made or received'; end if;
  if p_amount <= 0 then raise exception 'Amount must be more than zero'; end if;
  if not exists (select 1 from group_members where group_id = p_group and user_id = p_from)
     or not exists (select 1 from group_members where group_id = p_group and user_id = p_to) then
    raise exception 'Both people must be in the group';
  end if;
  if exists (select 1 from profiles where id in (p_from, p_to) and placeholder_group is not null) then
    raise exception 'They have not joined yet. A group admin can link them to their account first.';
  end if;
  -- If the receiver records it, they are confirming it themselves.
  st := case when auth.uid() = p_to then 'confirmed' else 'pending' end;
  insert into settlements (group_id, from_user, to_user, amount, note, status, created_by, responded_at)
  values (p_group, p_from, p_to, p_amount, nullif(trim(coalesce(p_note, '')), ''), st, auth.uid(),
          case when st = 'confirmed' then now() end)
  returning id into sid;
  return sid;
end $$;

-- Placeholders ------------------------------------------------------------

-- Add someone who hasn't joined yet, by name. Returns the placeholder's id.
create or replace function public.add_placeholder(p_group uuid, p_name text)
returns uuid language plpgsql volatile security definer set search_path = public as $$
declare v text := public.clean_display_name(p_name); pid uuid := gen_random_uuid();
begin
  if not public.is_admin(p_group) then raise exception 'Only a group admin can do this'; end if;
  if v is null then raise exception 'Enter a name'; end if;
  if exists (select 1 from group_members m join profiles p on p.id = m.user_id
              where m.group_id = p_group and lower(coalesce(p.display_name, p.username)) = lower(v)) then
    raise exception 'Someone called % is already in this group', v;
  end if;
  insert into profiles (id, username, display_name, placeholder_group)
  values (pid, '~' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 16), v, p_group);
  insert into group_members (group_id, user_id, role) values (p_group, pid, 'member');
  return pid;
end $$;

-- Remove a placeholder that isn't part of any expense yet.
create or replace function public.remove_placeholder(p_group uuid, p_user uuid)
returns void language plpgsql volatile security definer set search_path = public as $$
begin
  if not public.is_admin(p_group) then raise exception 'Only a group admin can do this'; end if;
  if not exists (select 1 from profiles where id = p_user and placeholder_group = p_group) then
    raise exception 'That is not a placeholder in this group';
  end if;
  if exists (select 1 from expense_shares where user_id = p_user) or exists (select 1 from expenses where paid_by = p_user) then
    raise exception 'They are part of some expenses. Link them to their account instead.';
  end if;
  delete from group_members where group_id = p_group and user_id = p_user;
  delete from profiles where id = p_user;
end $$;

-- Hand everything of a placeholder over to a real account (by username). Adds that person to the group if needed.
-- Returns their display name.
create or replace function public.link_placeholder(p_group uuid, p_placeholder uuid, p_username text)
returns text language plpgsql volatile security definer set search_path = public as $$
declare
  real public.profiles%rowtype;
  e record; ph jsonb; rl jsonb; merged jsonb;
  n_ph numeric; n_rl numeric;
begin
  if not public.is_admin(p_group) then raise exception 'Only a group admin can do this'; end if;
  if not exists (select 1 from profiles where id = p_placeholder and placeholder_group = p_group) then
    raise exception 'That is not a placeholder in this group';
  end if;
  select * into real from profiles
   where username = lower(trim(p_username)) and placeholder_group is null;
  if not found or real.username = (select owner_username from app_settings where id = 1) then
    raise exception 'No account with that username';
  end if;

  insert into group_members (group_id, user_id) values (p_group, real.id) on conflict do nothing;

  -- Shares: if both were in the same expense, add the amounts together
  update expense_shares r set amount = r.amount + ph.amount
    from expense_shares ph
   where ph.user_id = p_placeholder and r.user_id = real.id and r.expense_id = ph.expense_id;
  delete from expense_shares ph
   where ph.user_id = p_placeholder
     and exists (select 1 from expense_shares r where r.expense_id = ph.expense_id and r.user_id = real.id);
  update expense_shares set user_id = real.id where user_id = p_placeholder;
  update expenses set paid_by = real.id where paid_by = p_placeholder;
  update expenses set created_by = real.id where created_by = p_placeholder;

  -- The saved split inputs (used when the expense is edited) are keyed by person
  for e in select id, split_type, split_input from expenses
            where group_id = p_group and split_input -> 'people' ? p_placeholder::text loop
    ph := e.split_input -> 'people' -> p_placeholder::text;
    rl := e.split_input -> 'people' -> real.id::text;
    merged := ph;
    if rl is not null and coalesce((rl ->> 'included')::boolean, false) and coalesce((ph ->> 'included')::boolean, false) then
      n_ph := case when coalesce(ph ->> 'value', '') ~ '^[0-9]+(\.[0-9]+)?$' then (ph ->> 'value')::numeric
                   when e.split_type = 'parts' then 1 else 0 end;
      n_rl := case when coalesce(rl ->> 'value', '') ~ '^[0-9]+(\.[0-9]+)?$' then (rl ->> 'value')::numeric
                   when e.split_type = 'parts' then 1 else 0 end;
      merged := jsonb_build_object('included', true, 'value', case when e.split_type = 'equal' then '' else (n_ph + n_rl)::text end);
    elsif rl is not null and coalesce((rl ->> 'included')::boolean, false) then
      merged := rl;
    end if;
    update expenses
       set split_input = jsonb_set(split_input #- array['people', p_placeholder::text], array['people', real.id::text], merged)
     where id = e.id;
  end loop;

  update settlements set from_user = real.id where from_user = p_placeholder;
  update settlements set to_user = real.id where to_user = p_placeholder;
  update comments set user_id = real.id where user_id = p_placeholder;

  delete from group_members where group_id = p_group and user_id = p_placeholder;
  delete from profiles where id = p_placeholder;
  return coalesce(real.display_name, real.username);
end $$;

revoke execute on function public.add_placeholder(uuid, text) from public, anon;
revoke execute on function public.remove_placeholder(uuid, uuid) from public, anon;
revoke execute on function public.link_placeholder(uuid, uuid, text) from public, anon;
revoke execute on function public.handle_deleted_user() from public, anon, authenticated;
grant execute on function public.add_placeholder(uuid, text) to authenticated;
grant execute on function public.remove_placeholder(uuid, uuid) to authenticated;
grant execute on function public.link_placeholder(uuid, uuid, text) to authenticated;
