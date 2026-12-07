begin;

create schema fgms_security;
revoke all on schema fgms_security from public;
grant usage on schema fgms_security to anon, authenticated;

create table fgms_security.password_state (
  user_id uuid primary key references auth.users(id) on delete cascade,
  temporary_until timestamptz
);

create table fgms_security.password_operations (
  target_id uuid primary key references auth.users(id) on delete cascade,
  operation_id uuid unique not null,
  actor_id uuid not null,
  actor_session uuid not null,
  action text not null check (action in ('ADMIN_PASSWORD_RESET', 'PASSWORD_CHANGED')),
  deadline timestamptz not null,
  completed_in xid8
);

create table fgms_security.password_audit (
  created_at timestamptz not null default clock_timestamp(),
  actor_id uuid not null,
  actor_name text,
  actor_email text,
  actor_role text not null,
  target_id uuid not null,
  target_email text,
  action text not null
);
create index on fgms_security.password_audit (created_at desc);
revoke all on all tables in schema fgms_security from public, anon, authenticated, service_role;

create function fgms_security.live_session(user_id uuid, session_id uuid)
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (
    select from auth.sessions s
    where s.user_id = $1 and s.id = $2
      and (s.not_after is null or s.not_after > now())
  );
$$;

create function fgms_security.password_status(until_at timestamptz)
returns text language sql stable set search_path = ''
as $$
  select case when until_at is null then 'normal'
              when until_at <= now() then 'expired'
              else 'must_change' end;
$$;

create function fgms_security.can_use_erp()
returns boolean language sql stable security definer set search_path = ''
as $$
  select fgms_security.live_session(auth.uid(), (auth.jwt()->>'session_id')::uuid)
     and exists (
       select from public.profiles p where p.id = auth.uid() and p.status::text = 'active'
     )
     and not exists (
       select from fgms_security.password_state s
       where s.user_id = auth.uid() and s.temporary_until is not null
     );
$$;
revoke all on function fgms_security.can_use_erp() from public;
grant execute on function fgms_security.can_use_erp() to anon, authenticated;

-- PostgREST gates tables, views and RPCs, including security-definer RPCs.
-- Keep an existing pre-request hook out of the replacement path.
do $$
begin
  if exists (
    select from pg_catalog.pg_db_role_setting s
    cross join lateral unnest(s.setconfig) c
    where s.setrole in (0, 'authenticator'::regrole::oid)
      and s.setdatabase in (0, (select oid from pg_database where datname = current_database()))
      and c like 'pgrst.db_pre_request=%' and split_part(c, '=', 2) <> ''
  ) then
    raise exception 'Compose the existing PostgREST pre-request hook with the FGMS gate before applying this migration';
  end if;
end;
$$;

create function public.fgms_require_erp_session()
returns void language plpgsql stable security definer set search_path = ''
as $$
begin
  if coalesce(auth.jwt()->>'role', 'anon') = 'anon' or (
     auth.jwt()->>'role' = 'authenticated'
     and coalesce(current_setting('request.path', true), '') <> '/rpc/fgms_password_session'
     and not fgms_security.can_use_erp()) then
    raise insufficient_privilege using message = 'Sign in again or change your temporary password.';
  end if;
end;
$$;
revoke all on function public.fgms_require_erp_session() from public;
grant execute on function public.fgms_require_erp_session() to anon, authenticated, service_role;
alter role authenticator set pgrst.db_pre_request = 'public.fgms_require_erp_session';

-- Restrictive policies also apply when Realtime and Storage bypass PostgREST.
do $$
declare protected_table regclass;
begin
  foreach protected_table in array array[
    'public.profiles'::regclass, 'public.audit_logs'::regclass,
    'public.customers'::regclass, 'public.weight_presets'::regclass,
    'public.production_records'::regclass, 'public.delivery_records'::regclass,
    'public.resort_transactions'::regclass, 'public.qc_projects'::regclass,
    'public.qc_project_columns'::regclass, 'public.qc_files'::regclass,
    'public.qc_file_rows'::regclass, 'storage.objects'::regclass
  ] loop
    if not (select relrowsecurity from pg_catalog.pg_class where oid = protected_table) then
      raise exception 'Enable and review existing RLS on % before applying password management', protected_table;
    end if;
    execute format(
      'create policy fgms_password_session on %s as restrictive for all to anon, authenticated using ((select fgms_security.can_use_erp())) with check ((select fgms_security.can_use_erp()))',
      protected_table
    );
  end loop;
end;
$$;

-- Realtime cannot apply table RLS to DELETE events. This app uses soft deletes,
-- which are UPDATE events, so retain those and INSERT notifications.
do $$
declare publication record;
begin
  select pubinsert, pubupdate, pubtruncate into publication
  from pg_catalog.pg_publication where pubname = 'supabase_realtime' and pubdelete;
  if found then
    execute format(
      'alter publication supabase_realtime set (publish = %L)',
      concat_ws(', ',
        case when publication.pubinsert then 'insert' end,
        case when publication.pubupdate then 'update' end,
        case when publication.pubtruncate then 'truncate' end
      )
    );
  end if;
end;
$$;

create function public.fgms_password_session()
returns jsonb language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object('account_status', p.status,
                            'password_status', fgms_security.password_status(s.temporary_until))
  from public.profiles p
  left join fgms_security.password_state s on s.user_id = p.id
  where p.id = auth.uid()
    and fgms_security.live_session(p.id, (auth.jwt()->>'session_id')::uuid);
$$;

create function public.fgms_password_statuses(target_users uuid[])
returns table (user_id uuid, password_status text)
language sql stable security definer set search_path = ''
as $$
  select s.user_id, fgms_security.password_status(s.temporary_until)
  from fgms_security.password_state s
  where s.user_id = any(target_users) and s.temporary_until is not null
    and fgms_security.can_use_erp()
    and exists (select from public.profiles p where p.id = auth.uid()
                and p.status::text = 'active' and p.role::text = 'admin');
$$;

create function public.fgms_password_audit()
returns table (created_at timestamptz, actor_name text, actor_email text,
               actor_role text, action text, module text, record_number text,
               actor_id uuid, target_id uuid)
language sql stable security definer set search_path = ''
as $$
  select a.created_at, a.actor_name, a.actor_email, a.actor_role, a.action,
         'authentication'::text, coalesce(a.target_email, a.target_id::text),
         a.actor_id, a.target_id
  from fgms_security.password_audit a
  where fgms_security.can_use_erp()
    and exists (select from public.profiles p where p.id = auth.uid()
                and p.status::text = 'active' and p.role::text = 'admin');
$$;
revoke all on function public.fgms_password_session(), public.fgms_password_statuses(uuid[]),
  public.fgms_password_audit() from public, anon, authenticated;
grant execute on function public.fgms_password_session(), public.fgms_password_statuses(uuid[]),
  public.fgms_password_audit() to authenticated;

create function fgms_security.check_password_operation(
  actor uuid, actor_session uuid, target uuid, operation text
)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  actor_profile public.profiles%rowtype;
  target_profile public.profiles%rowtype;
  actor_expiry timestamptz;
begin
  if not fgms_security.live_session(actor, actor_session) then
    raise insufficient_privilege using message = 'Sign in again.';
  end if;
  select * into actor_profile from public.profiles where id = actor for share;
  if not found or actor_profile.status::text <> 'active' then
    raise insufficient_privilege using message = 'The account is not active.';
  end if;
  select temporary_until into actor_expiry from fgms_security.password_state where user_id = actor;
  if operation = 'PASSWORD_CHANGED' and actor = target then
    if actor_expiry <= clock_timestamp() then
      raise insufficient_privilege using message = 'Temporary password expired. Contact an Administrator.';
    end if;
    return;
  end if;
  if operation <> 'ADMIN_PASSWORD_RESET' or actor = target
     or actor_profile.role::text <> 'admin' or actor_expiry is not null then
    raise insufficient_privilege using message = 'Password reset is not permitted.';
  end if;
  select * into target_profile from public.profiles where id = target for share;
  if not found or target_profile.role::text = 'admin'
     or target_profile.status::text in ('pending', 'deleted') then
    raise insufficient_privilege using message = 'Password reset is not permitted for this account.';
  end if;
end;
$$;

-- The Edge Function alone can reserve an operation. The UUID binds this reservation
-- to the Auth admin request. An Auth failure leaves a short-lived reservation.
create function public.fgms_prepare_password_operation(
  actor uuid, actor_session uuid, target uuid, operation text, operation_id uuid
)
returns boolean language plpgsql security definer set search_path = ''
as $$
begin
  perform fgms_security.check_password_operation(actor, actor_session, target, operation);
  insert into fgms_security.password_operations as o
    (target_id, operation_id, actor_id, actor_session, action, deadline)
  values (target, $5, actor, actor_session, operation, clock_timestamp() + interval '90 seconds')
  on conflict (target_id) do update
    set operation_id = excluded.operation_id, actor_id = excluded.actor_id,
        actor_session = excluded.actor_session, action = excluded.action,
        deadline = excluded.deadline, completed_in = null
    where o.deadline < clock_timestamp() or o.completed_in is not null;
  return found;
end;
$$;
revoke all on function public.fgms_prepare_password_operation(uuid, uuid, uuid, text, uuid)
  from public, anon, authenticated;
grant execute on function public.fgms_prepare_password_operation(uuid, uuid, uuid, text, uuid)
  to service_role;

create function public.fgms_cancel_password_operation(operation_id uuid)
returns void language sql security definer set search_path = ''
as $$
  delete from fgms_security.password_operations o
  where o.operation_id = $1 and o.completed_in is null;
$$;
revoke all on function public.fgms_cancel_password_operation(uuid) from public, anon, authenticated;
grant execute on function public.fgms_cancel_password_operation(uuid) to service_role;

-- GoTrue's admin update performs the password UPDATE, revokes sessions, then updates
-- app_metadata in the same transaction. Match both UPDATEs before allowing commit.
create function fgms_security.begin_auth_password_update()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare op fgms_security.password_operations%rowtype;
begin
  select * into op from fgms_security.password_operations
  where target_id = new.id and deadline > clock_timestamp() and completed_in is null
  for update;
  if not found then
    raise insufficient_privilege using message = 'Use FGMS Password Management.';
  end if;
  perform fgms_security.check_password_operation(op.actor_id, op.actor_session, new.id, op.action);
  perform set_config('fgms.password_operation', op.operation_id::text, true);
  return new;
end;
$$;

create function fgms_security.finish_auth_password_update()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare op fgms_security.password_operations%rowtype;
begin
  if new.raw_app_meta_data->>'fgms_password_operation' is distinct from
       current_setting('fgms.password_operation', true) then
    raise insufficient_privilege using message = 'Password operation authorization did not match.';
  end if;
  update fgms_security.password_operations set completed_in = pg_current_xact_id()
  where target_id = new.id and operation_id::text = new.raw_app_meta_data->>'fgms_password_operation'
    and completed_in is null
  returning * into op;
  if not found then
    raise insufficient_privilege using message = 'Password operation authorization is missing.';
  end if;
  insert into fgms_security.password_state (user_id, temporary_until)
    values (new.id, case when op.action = 'ADMIN_PASSWORD_RESET'
                    then clock_timestamp() + interval '24 hours' end)
  on conflict (user_id) do update set temporary_until = excluded.temporary_until;
  insert into fgms_security.password_audit
    (actor_id, actor_name, actor_email, actor_role, target_id, target_email, action)
    select op.actor_id, p.full_name, p.email, p.role::text, new.id, new.email, op.action
    from public.profiles p where p.id = op.actor_id;
  new.raw_app_meta_data := new.raw_app_meta_data - 'fgms_password_operation';
  return new;
end;
$$;

create function fgms_security.assert_auth_password_update()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if not exists (
    select from fgms_security.password_operations
    where target_id = new.id and completed_in = pg_current_xact_id()
  ) then
    raise insufficient_privilege using message = 'Use FGMS Password Management.';
  end if;
  return null;
end;
$$;

create trigger fgms_password_begin before update of encrypted_password on auth.users
for each row when (old.encrypted_password is distinct from new.encrypted_password)
execute function fgms_security.begin_auth_password_update();

create trigger fgms_password_finish before update of raw_app_meta_data on auth.users
for each row when (new.raw_app_meta_data ? 'fgms_password_operation')
execute function fgms_security.finish_auth_password_update();

create constraint trigger fgms_password_assert after update of encrypted_password on auth.users
deferrable initially deferred
for each row when (old.encrypted_password is distinct from new.encrypted_password)
execute function fgms_security.assert_auth_password_update();

-- Expired credentials cannot create new Auth sessions, even outside the ERP.
create function fgms_security.reject_expired_auth_session()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if exists (
    select from fgms_security.password_state s
    where s.user_id = new.user_id and s.temporary_until <= clock_timestamp()
  ) then
    raise insufficient_privilege using message = 'Temporary password expired. Contact an Administrator.';
  end if;
  return new;
end;
$$;

create trigger fgms_password_auth_session before insert on auth.sessions
for each row execute function fgms_security.reject_expired_auth_session();

-- Optional Auth Password Verification Attempt hook for projects that support it.
-- It supplies a specific sign-in error after a correct expired password.
create function public.fgms_password_verification(event jsonb)
returns jsonb language sql stable security definer set search_path = ''
as $$
  select case when event->'valid' = 'true'::jsonb and exists (
    select from fgms_security.password_state s
    where s.user_id = (event->>'user_id')::uuid and s.temporary_until <= now()
  ) then jsonb_build_object(
    'decision', 'reject', 'message', 'Your temporary password has expired. Contact an Administrator.',
    'should_logout_user', false
  ) else jsonb_build_object('decision', 'continue') end;
$$;
revoke all on function public.fgms_password_verification(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.fgms_password_verification(jsonb) to supabase_auth_admin;

revoke execute on function fgms_security.live_session(uuid, uuid),
  fgms_security.password_status(timestamptz),
  fgms_security.check_password_operation(uuid, uuid, uuid, text),
  fgms_security.begin_auth_password_update(), fgms_security.finish_auth_password_update(),
  fgms_security.assert_auth_password_update(), fgms_security.reject_expired_auth_session()
  from public, anon, authenticated;

notify pgrst, 'reload config';
notify pgrst, 'reload schema';
commit;
