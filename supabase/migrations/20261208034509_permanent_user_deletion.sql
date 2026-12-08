-- Build 4.6.3: permanent account deletion through the existing admin RPC.

-- The browser audit path still accepts existing login and QC events.

create policy audit_server_user_management on public.audit_logs
  as restrictive for insert to authenticated
  with check (module <> 'user_management' and action <> 'PERMANENT DELETE USER');

CREATE OR REPLACE FUNCTION public.is_admin()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select coalesce(public.my_role() = 'admin'::public.app_role, false)
     and exists (
       select 1 from auth.sessions s
       where s.id = nullif(auth.jwt() ->> 'session_id', '')::uuid
         and s.user_id = auth.uid()
     )
$function$;

CREATE OR REPLACE FUNCTION public.prepare_record_update()
 RETURNS trigger
 LANGUAGE plpgsql
SET search_path TO ''
AS $function$
begin
  -- Preserve timestamps and versions when a profile FK clears attribution.
  if pg_catalog.pg_trigger_depth() > 1
     and (to_jsonb(new) - array['created_by', 'updated_by', 'deleted_by'])
         = (to_jsonb(old) - array['created_by', 'updated_by', 'deleted_by']) then
    return new;
  end if;

  new.updated_at := now();
  new.updated_by := auth.uid();
  new.version := old.version + 1;
  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION public.validate_resort_quantity()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  total_fail integer;
  total_resorted integer;
begin
  if tg_op = 'UPDATE' then
    if pg_catalog.pg_trigger_depth() > 1
       and (to_jsonb(new) - array['created_by', 'updated_by', 'deleted_by'])
           = (to_jsonb(old) - array['created_by', 'updated_by', 'deleted_by']) then
      return new;
    end if;
  end if;

  -- Soft delete must always be possible; its stock effect will simply be reversed.
  if new.deleted_at is not null then
    return new;
  end if;

  if new.bags is null or new.bags <= 0 then
    raise exception 'Re-sort Qty must be more than 0.';
  end if;

  if new.actual_output_bags is null or new.actual_output_bags <= 0 then
    raise exception 'Actual Output must be more than 0.';
  end if;

  if new.actual_output_bags > new.bags then
    raise exception 'Actual Output cannot exceed Re-sort Qty.';
  end if;

  select coalesce(sum(fail_bags), 0)::integer
  into total_fail
  from public.production_records
  where customer_id = new.customer_id
    and weight_id = new.weight_id
    and deleted_at is null;

  select coalesce(sum(bags), 0)::integer
  into total_resorted
  from public.resort_transactions
  where customer_id = new.customer_id
    and weight_id = new.weight_id
    and deleted_at is null
    and id <> new.id;

  if new.bags > greatest(total_fail - total_resorted, 0) then
    raise exception 'Cannot exceed Remaining Fail Bags. Remaining: % bags.', greatest(total_fail - total_resorted, 0);
  end if;

  new.updated_at := now();
  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION public.admin_manage_user(p_action text, p_user_id uuid, p_role public.app_role DEFAULT NULL::public.app_role)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_target public.profiles%rowtype;
  v_before jsonb;
  v_after jsonb;
  v_active_admins integer;
  v_action text;
begin
  if not public.is_admin() then
    raise exception 'Admin permission required.' using errcode = '42501';
  end if;

  -- Check authorization again after waiting for any concurrent admin action.
  perform pg_catalog.pg_advisory_xact_lock(734379, 463);
  if not public.is_admin() then
    raise exception 'Admin permission required.' using errcode = '42501';
  end if;

  select * into v_target from public.profiles where id = p_user_id for update;
  if not found then
    raise exception 'User account not found.';
  end if;

  if p_user_id = auth.uid() then
    raise exception 'You cannot change, disable or delete your own account.';
  end if;

  v_before := to_jsonb(v_target);

  select count(*) into v_active_admins
  from public.profiles
  where role = 'admin'::public.app_role and status = 'active';

  if v_target.role = 'admin'::public.app_role
     and v_target.status = 'active'
     and (
       p_action in ('disable','delete','permanent_delete')
       or (p_action in ('approve','change_role') and p_role is distinct from 'admin'::public.app_role)
     )
     and v_active_admins <= 1 then
    raise exception 'The final active Admin cannot be demoted, disabled or deleted.';
  end if;

  if p_action = 'permanent_delete' then
    -- The auth FK cascades remove the profile, sessions and refresh tokens.
    -- Existing business FKs only clear references to the deleted profile.
    delete from auth.users where id = p_user_id;
    if not found then
      raise exception 'User account not found.';
    end if;
    v_action := 'PERMANENT DELETE USER';
  elsif p_action = 'approve' then
    if p_role is null then raise exception 'Please select a role.'; end if;
    update public.profiles set role = p_role, status = 'active' where id = p_user_id;
    v_action := 'APPROVE USER';
  elsif p_action = 'change_role' then
    if p_role is null then raise exception 'Please select a role.'; end if;
    update public.profiles set role = p_role where id = p_user_id and status <> 'deleted';
    v_action := 'CHANGE USER ROLE';
  elsif p_action = 'disable' then
    update public.profiles set status = 'disabled' where id = p_user_id;
    v_action := 'DISABLE USER';
  elsif p_action = 'enable' then
    update public.profiles set status = 'active' where id = p_user_id and status <> 'deleted';
    v_action := 'ENABLE USER';
  elsif p_action = 'delete' then
    update public.profiles set status = 'deleted' where id = p_user_id;
    v_action := 'DELETE USER';
  elsif p_action = 'restore' then
    update public.profiles set status = 'disabled' where id = p_user_id and status = 'deleted';
    v_action := 'RESTORE USER';
  else
    raise exception 'Unsupported user management action.';
  end if;

  select to_jsonb(p) into v_after from public.profiles p where p.id = p_user_id;

  insert into public.audit_logs (
    action, module, record_type, record_id, record_number, old_data, new_data
  ) values (
    v_action,
    'user_management',
    'profile',
    p_user_id,
    coalesce(v_target.employee_id, v_target.email),
    v_before,
    v_after
  );

  return jsonb_build_object('ok', true, 'action', p_action, 'user_id', p_user_id);
end;
$function$;

revoke execute on function public.admin_manage_user(text, uuid, public.app_role) from public, anon;
grant execute on function public.admin_manage_user(text, uuid, public.app_role) to authenticated;
