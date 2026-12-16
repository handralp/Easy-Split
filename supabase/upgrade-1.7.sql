-- Easy-Split upgrade to 1.7: no more personal recovery codes.
-- Password resets now come only from the superadmin or a group admin.
-- Run this ONCE in Supabase -> SQL Editor, before you push the 1.7 files. Safe to run again.

-- Old recovery codes stop working
update public.profiles set recovery_hash = null where recovery_hash is not null;
drop function if exists public.new_recovery_code();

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
