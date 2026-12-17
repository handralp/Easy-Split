-- =====================================================================
-- Easy-Split - database setup
-- Paste this whole file into Supabase > SQL Editor > New query > Run.
-- Safe to run on a fresh project. All money is stored in paise (1 rupee = 100).
-- =====================================================================

create extension if not exists pgcrypto with schema extensions;

-- ---------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------

create table if not exists public.profiles (
  id                 uuid primary key references auth.users(id) on delete cascade,
  username           text not null unique check (username ~ '^[a-z0-9_.]{3,20}$'),
  display_name       text,
  theme              text not null default 'classic',
  recovery_hash      text,
  reset_fails        int  not null default 0,
  reset_locked_until timestamptz,
  created_at         timestamptz not null default now()
);
-- Old personal recovery codes no longer work (removed in 1.7).
update public.profiles set recovery_hash = null where recovery_hash is not null;

-- Display name: what other people see. The username stays private (used only to sign in).
alter table public.profiles add column if not exists display_name text;
alter table public.profiles drop constraint if exists profiles_display_name_check;
alter table public.profiles add constraint profiles_display_name_check
  check (display_name is null or char_length(display_name) between 1 and 30);

create table if not exists public.groups (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (char_length(name) between 1 and 60),
  invite_code text not null unique,
  created_by  uuid not null references public.profiles(id),
  created_at  timestamptz not null default now()
);

create table if not exists public.group_members (
  group_id  uuid not null references public.groups(id) on delete cascade,
  user_id   uuid not null references public.profiles(id),
  role      text not null default 'member' check (role in ('admin','member')),
  joined_at timestamptz not null default now(),
  primary key (group_id, user_id)
);

create table if not exists public.expenses (
  id           uuid primary key default gen_random_uuid(),
  group_id     uuid not null references public.groups(id) on delete cascade,
  description  text not null check (char_length(description) between 1 and 100),
  category     text not null default 'other',
  expense_date date not null default current_date,
  paid_by      uuid not null references public.profiles(id),
  subtotal     bigint not null check (subtotal > 0),        -- amount before extra charges
  total        bigint not null check (total >= 0),          -- amount after GST / service charge etc.
  split_type   text not null check (split_type in ('equal','exact','parts','percent')),
  split_input  jsonb not null default '{}'::jsonb,          -- raw form values, used when editing
  charges      jsonb not null default '[]'::jsonb,          -- [{label, percent, amount}]
  created_by   uuid not null references public.profiles(id),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists expenses_group_idx on public.expenses(group_id);

create table if not exists public.expense_shares (
  expense_id uuid not null references public.expenses(id) on delete cascade,
  group_id   uuid not null references public.groups(id) on delete cascade,
  user_id    uuid not null references public.profiles(id),
  amount     bigint not null check (amount >= 0),           -- what this person owes for the expense
  primary key (expense_id, user_id)
);
create index if not exists shares_group_idx on public.expense_shares(group_id);

create table if not exists public.comments (
  id         uuid primary key default gen_random_uuid(),
  expense_id uuid not null references public.expenses(id) on delete cascade,
  group_id   uuid not null references public.groups(id) on delete cascade,
  user_id    uuid not null references public.profiles(id),
  body       text not null check (char_length(body) between 1 and 1000),
  created_at timestamptz not null default now()
);
create index if not exists comments_group_idx on public.comments(group_id);

create table if not exists public.settlements (
  id           uuid primary key default gen_random_uuid(),
  group_id     uuid not null references public.groups(id) on delete cascade,
  from_user    uuid not null references public.profiles(id),  -- person who paid
  to_user      uuid not null references public.profiles(id),  -- person who received
  amount       bigint not null check (amount > 0),
  note         text,
  status       text not null default 'pending'
               check (status in ('pending','confirmed','rejected','cancelled')),
  created_by   uuid not null references public.profiles(id),
  created_at   timestamptz not null default now(),
  responded_at timestamptz,
  check (from_user <> to_user)
);
create index if not exists settlements_group_idx on public.settlements(group_id);

-- One-time password reset codes issued by a group admin
create table if not exists public.password_resets (
  user_id    uuid primary key references public.profiles(id) on delete cascade,
  code_hash  text not null,
  issued_by  uuid not null references public.profiles(id),
  expires_at timestamptz not null
);

-- Used by the keep-alive job so the free project is never idle
create table if not exists public.keepalive (
  id        int primary key default 1 check (id = 1),
  pinged_at timestamptz not null default now()
);
insert into public.keepalive (id) values (1) on conflict do nothing;

-- App-wide switches, controlled by the SUPERADMIN account.
-- The superadmin is the account with the username below. Create it yourself in the Supabase
-- dashboard (README, step 1.6). Nobody can sign up with this username from the app.
-- To use a different superadmin username, change it here before running, or later with:
--   update public.app_settings set owner_username = 'newname';
create table if not exists public.app_settings (
  id             int primary key default 1 check (id = 1),
  owner_username text not null default 'superadmin',
  signups_open boolean not null default true,   -- false = nobody new can create an account
  paused       boolean not null default false,  -- true = only the owner can use the app
  updated_at   timestamptz not null default now()
);
alter table public.app_settings add column if not exists owner_username text not null default 'superadmin';
insert into public.app_settings (id) values (1) on conflict do nothing;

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

-- ---------------------------------------------------------------------
-- Row level security: members can READ their groups' data.
-- All WRITES go through the functions below, which check permissions.
-- ---------------------------------------------------------------------

alter table public.profiles        enable row level security;
alter table public.groups          enable row level security;
alter table public.group_members   enable row level security;
alter table public.expenses        enable row level security;
alter table public.expense_shares  enable row level security;
alter table public.comments        enable row level security;
alter table public.settlements     enable row level security;
alter table public.password_resets enable row level security;
alter table public.keepalive       enable row level security;
alter table public.app_settings    enable row level security;

-- Is the caller the app owner?
create or replace function public.is_owner()
returns boolean language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and exists (
    select 1 from app_settings s join profiles p on p.username = s.owner_username
     where s.id = 1 and p.id = auth.uid());
$$;

-- False while the owner has paused the app (the owner can always use it).
create or replace function public.app_active()
returns boolean language sql stable security definer set search_path = public as $$
  select not coalesce((select paused from app_settings where id = 1), false) or public.is_owner();
$$;

create or replace function public.is_member(gid uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select public.app_active()
     and exists (select 1 from group_members where group_id = gid and user_id = auth.uid());
$$;

create or replace function public.is_admin(gid uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select public.app_active()
     and exists (select 1 from group_members where group_id = gid and user_id = auth.uid() and role = 'admin');
$$;

drop policy if exists "profiles readable" on public.profiles;
create policy "profiles readable" on public.profiles for select to authenticated using (true);
-- Hide the secret columns: only these columns can be read by the app.
revoke all on public.profiles from anon, authenticated;
grant select (id, username, display_name, theme, created_at, placeholder_group) on public.profiles to authenticated;

drop policy if exists "groups readable" on public.groups;
create policy "groups readable" on public.groups for select to authenticated using (public.is_member(id));

drop policy if exists "members readable" on public.group_members;
create policy "members readable" on public.group_members for select to authenticated using (public.is_member(group_id));

drop policy if exists "expenses readable" on public.expenses;
create policy "expenses readable" on public.expenses for select to authenticated using (public.is_member(group_id));

drop policy if exists "shares readable" on public.expense_shares;
create policy "shares readable" on public.expense_shares for select to authenticated using (public.is_member(group_id));

drop policy if exists "comments readable" on public.comments;
create policy "comments readable" on public.comments for select to authenticated using (public.is_member(group_id));

drop policy if exists "settlements readable" on public.settlements;
create policy "settlements readable" on public.settlements for select to authenticated using (public.is_member(group_id));

revoke all on public.password_resets from anon, authenticated;
revoke all on public.keepalive from anon, authenticated;
revoke all on public.app_settings from anon, authenticated;

-- ---------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------

-- Random code from an alphabet without look-alike characters (no 0/O, 1/I/L)
create or replace function public.random_code(len int)
returns text language plpgsql volatile set search_path = public, extensions as $$
declare
  alphabet text := '23456789ABCDEFGHJKMNPQRSTUVWXYZ'; -- 31 chars
  b bytea := extensions.gen_random_bytes(len * 2);
  s text := '';
  i int;
begin
  for i in 0 .. len - 1 loop
    s := s || substr(alphabet, ((get_byte(b, i * 2) * 256 + get_byte(b, i * 2 + 1)) % 31) + 1, 1);
  end loop;
  return s;
end $$;

create or replace function public.normalize_code(c text)
returns text language sql immutable as $$
  select upper(regexp_replace(coalesce(c, ''), '[^A-Za-z0-9]', '', 'g'));
$$;

-- Net balance of one person in a group, in paise.
-- Positive = the group owes them. Negative = they owe the group.
create or replace function public.member_net(gid uuid, uid uuid)
returns bigint language sql stable security definer set search_path = public as $$
  select
      coalesce((select sum(total)    from expenses       where group_id = gid and paid_by = uid), 0)
    - coalesce((select sum(amount)   from expense_shares where group_id = gid and user_id = uid), 0)
    + coalesce((select sum(amount)   from settlements    where group_id = gid and from_user = uid and status = 'confirmed'), 0)
    - coalesce((select sum(amount)   from settlements    where group_id = gid and to_user   = uid and status = 'confirmed'), 0);
$$;

-- ---------------------------------------------------------------------
-- Accounts: username + password only
-- ---------------------------------------------------------------------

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

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

create or replace function public.username_available(p_username text)
returns boolean language sql stable security definer set search_path = public as $$
  select not exists (select 1 from profiles where username = lower(trim(p_username)))
     and lower(trim(p_username)) <> coalesce((select owner_username from app_settings where id = 1), '');
$$;

-- (Personal recovery codes were removed in 1.7: resets come only from the superadmin or a group admin.)
drop function if exists public.new_recovery_code();

-- A group admin issues a one-time reset code (valid 24 hours) for a member who lost access.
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

-- Reset a password with a code from the superadmin or a group admin.
-- Works without signing in. 5 wrong tries lock the username for 30 minutes.
create or replace function public.reset_password(p_username text, p_code text, p_new_password text)
returns jsonb language plpgsql volatile security definer set search_path = public, extensions as $$
declare
  prof public.profiles%rowtype;
  pr   public.password_resets%rowtype;
  code text := public.normalize_code(p_code);
  ok   boolean := false;
begin
  if coalesce(length(p_new_password), 0) < 6 then
    return jsonb_build_object('ok', false, 'error', 'Password must be at least 6 characters');
  end if;

  select * into prof from profiles where username = lower(trim(p_username));
  if not found then
    return jsonb_build_object('ok', false, 'error', 'Username or code is wrong');
  end if;
  if prof.reset_locked_until is not null and prof.reset_locked_until > now() then
    return jsonb_build_object('ok', false, 'error', 'Too many wrong tries. Try again in 30 minutes.');
  end if;

  select * into pr from password_resets where user_id = prof.id and expires_at > now();
  if found and pr.code_hash = extensions.crypt(code, pr.code_hash) then
    ok := true;
    delete from password_resets where user_id = prof.id;
  end if;

  if not ok then
    update profiles
       set reset_fails = case when reset_fails + 1 >= 5 then 0 else reset_fails + 1 end,
           reset_locked_until = case when reset_fails + 1 >= 5 then now() + interval '30 minutes' else null end
     where id = prof.id;
    return jsonb_build_object('ok', false, 'error', 'Username or code is wrong');
  end if;

  update auth.users
     set encrypted_password = extensions.crypt(p_new_password, extensions.gen_salt('bf', 10)),
         updated_at = now()
   where id = prof.id;
  -- sign the account out everywhere
  begin
    delete from auth.refresh_tokens where user_id::text = prof.id::text;
    delete from auth.sessions where user_id = prof.id;
  exception when others then null;
  end;

  update profiles set reset_fails = 0, reset_locked_until = null where id = prof.id;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.set_display_name(p_name text)
returns text language plpgsql volatile security definer set search_path = public as $$
declare v text := public.clean_display_name(p_name);
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  update profiles set display_name = v where id = auth.uid();
  return v;
end $$;

create or replace function public.set_theme(p_theme text)
returns void language sql volatile security definer set search_path = public as $$
  update profiles set theme = left(p_theme, 20) where id = auth.uid();
$$;

-- ---------------------------------------------------------------------
-- Owner controls
-- ---------------------------------------------------------------------

-- Public status, read by the app before and after sign-in.
create or replace function public.app_status()
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'signups_open', coalesce(s.signups_open, true),
    'paused', coalesce(s.paused, false),
    'is_owner', public.is_owner(),
    'has_owner', exists (select 1 from profiles p where p.username = s.owner_username))
  from app_settings s where s.id = 1;
$$;

create or replace function public.set_app_settings(p_signups_open boolean, p_paused boolean)
returns jsonb language plpgsql volatile security definer set search_path = public as $$
begin
  if not public.is_owner() then raise exception 'Only the app owner can do this'; end if;
  update app_settings
     set signups_open = coalesce(p_signups_open, signups_open),
         paused = coalesce(p_paused, paused),
         updated_at = now()
   where id = 1;
  return public.app_status();
end $$;

-- The owner gives anyone a temporary reset code (valid 24 hours, works once).
create or replace function public.owner_issue_reset_code(p_username text)
returns text language plpgsql volatile security definer set search_path = public, extensions as $$
declare uid uuid; code text;
begin
  if not public.is_owner() then raise exception 'Only the app owner can do this'; end if;
  select id into uid from profiles where username = lower(trim(p_username));
  if uid is null then raise exception 'No account with that username'; end if;
  if uid = auth.uid() then raise exception 'Use Settings to change your own password'; end if;
  code := public.random_code(8);
  insert into password_resets (user_id, code_hash, issued_by, expires_at)
  values (uid, extensions.crypt(code, extensions.gen_salt('bf', 10)), auth.uid(), now() + interval '24 hours')
  on conflict (user_id) do update
    set code_hash = excluded.code_hash, issued_by = excluded.issued_by, expires_at = excluded.expires_at;
  update profiles set reset_fails = 0, reset_locked_until = null where id = uid;
  return substr(code, 1, 4) || '-' || substr(code, 5, 4);
end $$;

-- The owner's list of all accounts (usernames only).
drop function if exists public.owner_list_users();
create or replace function public.owner_list_users()
returns table (id uuid, username text, display_name text, created_at timestamptz, groups int)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_owner() then raise exception 'Only the app owner can do this'; end if;
  return query
    select p.id, p.username, p.display_name, p.created_at, (select count(*)::int from group_members m where m.user_id = p.id)
      from profiles p where p.placeholder_group is null order by p.username;
end $$;

-- ---------------------------------------------------------------------
-- Groups
-- ---------------------------------------------------------------------

create or replace function public.create_group(p_name text)
returns uuid language plpgsql volatile security definer set search_path = public as $$
declare gid uuid; code text;
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  if not public.app_active() then raise exception 'The app is paused by its owner'; end if;
  loop
    code := public.random_code(8);
    exit when not exists (select 1 from groups where invite_code = code);
  end loop;
  insert into groups (name, invite_code, created_by) values (trim(p_name), code, auth.uid()) returning id into gid;
  insert into group_members (group_id, user_id, role) values (gid, auth.uid(), 'admin');
  return gid;
end $$;

create or replace function public.join_group(p_code text)
returns uuid language plpgsql volatile security definer set search_path = public as $$
declare gid uuid;
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  if not public.app_active() then raise exception 'The app is paused by its owner'; end if;
  select id into gid from groups where invite_code = public.normalize_code(p_code);
  if gid is null then raise exception 'No group found with that invite code'; end if;
  insert into group_members (group_id, user_id) values (gid, auth.uid()) on conflict do nothing;
  return gid;
end $$;

drop function if exists public.admin_add_member(uuid, text);

create or replace function public.rename_group(p_group uuid, p_name text)
returns void language plpgsql volatile security definer set search_path = public as $$
begin
  if not public.is_admin(p_group) then raise exception 'Only a group admin can do this'; end if;
  update groups set name = trim(p_name) where id = p_group;
end $$;

create or replace function public.regenerate_invite(p_group uuid)
returns text language plpgsql volatile security definer set search_path = public as $$
declare code text;
begin
  if not public.is_admin(p_group) then raise exception 'Only a group admin can do this'; end if;
  loop
    code := public.random_code(8);
    exit when not exists (select 1 from groups where invite_code = code);
  end loop;
  update groups set invite_code = code where id = p_group;
  return code;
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

-- Leaving is only allowed once the person is fully settled.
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

-- The app always downloads an Excel export before calling this.
create or replace function public.delete_group(p_group uuid)
returns void language plpgsql volatile security definer set search_path = public as $$
begin
  if not public.is_admin(p_group) then raise exception 'Only a group admin can delete the group'; end if;
  delete from groups where id = p_group;
end $$;

-- ---------------------------------------------------------------------
-- Expenses and comments
-- ---------------------------------------------------------------------

-- Create (p_id null) or edit (p_id given) an expense. Only the person who added it can edit.
-- p_shares: [{"user_id": "...", "amount": 12345}, ...] in paise, must add up to p_total.
create or replace function public.save_expense(
  p_id uuid, p_group uuid, p_description text, p_category text, p_date date,
  p_paid_by uuid, p_subtotal bigint, p_total bigint, p_split_type text,
  p_split_input jsonb, p_charges jsonb, p_shares jsonb)
returns uuid language plpgsql volatile security definer set search_path = public as $$
declare
  eid uuid := p_id;
  s jsonb;
  share_sum bigint := 0;
  uid uuid;
begin
  if not public.is_member(p_group) then raise exception 'You are not in this group'; end if;

  if eid is not null then
    if not exists (select 1 from expenses where id = eid and group_id = p_group and created_by = auth.uid()) then
      raise exception 'Only the person who added this expense can edit it';
    end if;
  end if;

  if not exists (select 1 from group_members where group_id = p_group and user_id = p_paid_by)
     and not exists (select 1 from expenses where id = eid and paid_by = p_paid_by) then
    raise exception 'The payer must be in the group';
  end if;

  if jsonb_typeof(p_shares) <> 'array' or jsonb_array_length(p_shares) = 0 then
    raise exception 'Pick at least one person to split with';
  end if;

  for s in select * from jsonb_array_elements(p_shares) loop
    uid := (s ->> 'user_id')::uuid;
    if not exists (select 1 from group_members where group_id = p_group and user_id = uid)
       and not exists (select 1 from expense_shares where expense_id = eid and user_id = uid) then
      raise exception 'Everyone in the split must be in the group';
    end if;
    if (s ->> 'amount')::bigint < 0 then raise exception 'Shares cannot be negative'; end if;
    share_sum := share_sum + (s ->> 'amount')::bigint;
  end loop;

  if share_sum <> p_total then
    raise exception 'Shares (%) do not add up to the total (%)', share_sum, p_total;
  end if;

  if eid is null then
    insert into expenses (group_id, description, category, expense_date, paid_by, subtotal, total,
                          split_type, split_input, charges, created_by)
    values (p_group, trim(p_description), coalesce(p_category, 'other'), coalesce(p_date, current_date),
            p_paid_by, p_subtotal, p_total, p_split_type, coalesce(p_split_input, '{}'),
            coalesce(p_charges, '[]'), auth.uid())
    returning id into eid;
  else
    update expenses
       set description = trim(p_description), category = coalesce(p_category, 'other'),
           expense_date = coalesce(p_date, current_date), paid_by = p_paid_by,
           subtotal = p_subtotal, total = p_total, split_type = p_split_type,
           split_input = coalesce(p_split_input, '{}'), charges = coalesce(p_charges, '[]'),
           updated_at = now()
     where id = eid;
    delete from expense_shares where expense_id = eid;
  end if;

  insert into expense_shares (expense_id, group_id, user_id, amount)
  select eid, p_group, (x ->> 'user_id')::uuid, sum((x ->> 'amount')::bigint)
    from jsonb_array_elements(p_shares) x
   group by (x ->> 'user_id')::uuid;

  return eid;
end $$;

create or replace function public.delete_expense(p_id uuid)
returns void language plpgsql volatile security definer set search_path = public as $$
begin
  if not exists (select 1 from expenses where id = p_id and created_by = auth.uid()) then
    raise exception 'Only the person who added this expense can delete it';
  end if;
  delete from expenses where id = p_id;
end $$;

create or replace function public.add_comment(p_expense uuid, p_body text)
returns uuid language plpgsql volatile security definer set search_path = public as $$
declare gid uuid; cid uuid;
begin
  select group_id into gid from expenses where id = p_expense;
  if gid is null or not public.is_member(gid) then raise exception 'You are not in this group'; end if;
  insert into comments (expense_id, group_id, user_id, body)
  values (p_expense, gid, auth.uid(), trim(p_body)) returning id into cid;
  return cid;
end $$;

create or replace function public.delete_comment(p_id uuid)
returns void language plpgsql volatile security definer set search_path = public as $$
begin
  delete from comments where id = p_id and user_id = auth.uid();
end $$;

-- ---------------------------------------------------------------------
-- Settling up: a payment only counts once the RECEIVER confirms it.
-- ---------------------------------------------------------------------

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

create or replace function public.respond_settlement(p_id uuid, p_accept boolean)
returns void language plpgsql volatile security definer set search_path = public as $$
begin
  update settlements
     set status = case when p_accept then 'confirmed' else 'rejected' end, responded_at = now()
   where id = p_id and to_user = auth.uid() and status = 'pending';
  if not found then raise exception 'Only the person receiving the money can confirm it'; end if;
end $$;

create or replace function public.cancel_settlement(p_id uuid)
returns void language plpgsql volatile security definer set search_path = public as $$
begin
  update settlements set status = 'cancelled', responded_at = now()
   where id = p_id and from_user = auth.uid() and status = 'pending';
  if not found then raise exception 'Only a pending payment you sent can be cancelled'; end if;
end $$;

-- ---------------------------------------------------------------------
-- Keep-alive (called by the GitHub Action every few days)
-- ---------------------------------------------------------------------

create or replace function public.ping()
returns timestamptz language sql volatile security definer set search_path = public as $$
  update keepalive set pinged_at = now() where id = 1 returning pinged_at;
$$;

-- ---------------------------------------------------------------------
-- Function permissions
-- ---------------------------------------------------------------------

revoke execute on all functions in schema public from public, anon, authenticated;
grant execute on function public.username_available(text)            to anon, authenticated;
grant execute on function public.reset_password(text, text, text)    to anon, authenticated;
grant execute on function public.ping()                               to anon, authenticated;
grant execute on function public.normalize_code(text)                 to anon, authenticated;
grant execute on function public.app_status()                         to anon, authenticated;
grant execute on function public.is_owner()                           to authenticated;
grant execute on function public.app_active()                         to authenticated;
grant execute on function public.set_app_settings(boolean, boolean)   to authenticated;
grant execute on function public.owner_issue_reset_code(text)         to authenticated;
grant execute on function public.owner_list_users()                   to authenticated;
grant execute on function public.is_member(uuid)                      to authenticated;
grant execute on function public.is_admin(uuid)                       to authenticated;
grant execute on function public.member_net(uuid, uuid)               to authenticated;
grant execute on function public.admin_issue_reset_code(uuid, uuid)   to authenticated;
grant execute on function public.set_theme(text)                      to authenticated;
grant execute on function public.set_display_name(text)               to authenticated;
grant execute on function public.create_group(text)                   to authenticated;
grant execute on function public.join_group(text)                     to authenticated;
grant execute on function public.add_placeholder(uuid, text)          to authenticated;
grant execute on function public.remove_placeholder(uuid, uuid)        to authenticated;
grant execute on function public.link_placeholder(uuid, uuid, text)    to authenticated;
grant execute on function public.rename_group(uuid, text)             to authenticated;
grant execute on function public.regenerate_invite(uuid)              to authenticated;
grant execute on function public.make_admin(uuid, uuid)               to authenticated;
grant execute on function public.leave_group(uuid)                    to authenticated;
grant execute on function public.delete_group(uuid)                   to authenticated;
grant execute on function public.save_expense(uuid, uuid, text, text, date, uuid, bigint, bigint, text, jsonb, jsonb, jsonb) to authenticated;
grant execute on function public.delete_expense(uuid)                 to authenticated;
grant execute on function public.add_comment(uuid, text)              to authenticated;
grant execute on function public.delete_comment(uuid)                 to authenticated;
grant execute on function public.record_settlement(uuid, uuid, uuid, bigint, text) to authenticated;
grant execute on function public.respond_settlement(uuid, boolean)    to authenticated;
grant execute on function public.cancel_settlement(uuid)              to authenticated;
-- random_code and handle_new_user stay private (used only inside other functions).

-- ---------------------------------------------------------------------
-- Live updates: everyone in a group sees new expenses without refreshing
-- ---------------------------------------------------------------------
do $$
begin
  begin alter publication supabase_realtime add table public.expenses;       exception when others then null; end;
  begin alter publication supabase_realtime add table public.expense_shares; exception when others then null; end;
  begin alter publication supabase_realtime add table public.settlements;    exception when others then null; end;
  begin alter publication supabase_realtime add table public.comments;       exception when others then null; end;
  begin alter publication supabase_realtime add table public.group_members;  exception when others then null; end;
end $$;
