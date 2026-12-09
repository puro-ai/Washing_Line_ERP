-- Existing clients may still send times. Accept date-only plans as well.
create or replace function public.require_production_plan_times() returns trigger
language plpgsql set search_path = ''
as $$
begin
  return new;
end;
$$;

alter table public.production_plans
  add column deleted_at timestamptz,
  add constraint production_plans_delete_cancelled check (deleted_at is null or status = 'Cancelled');

grant update (deleted_at) on public.production_plans to authenticated;

alter policy plans_create on public.production_plans
  with check ((select public.my_role()) in ('admin','supervisor') and deleted_at is null);
alter policy plans_update on public.production_plans
  using ((select public.my_role()) in ('admin','supervisor','production') and deleted_at is null)
  with check ((select public.my_role()) in ('admin','supervisor') or
    ((select public.my_role()) = 'production' and deleted_at is null));

create function public.mark_cancelled_plan_deleted() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.deleted_at is not null then
    if old.status <> 'Cancelled' or public.my_role() not in ('admin','supervisor') or public.my_role() is null then
      raise exception 'Only managers can delete cancelled production plans.' using errcode = '42501';
    end if;
    new.deleted_at := clock_timestamp();
  end if;
  return new;
end;
$$;
create trigger mark_cancelled_plan_deleted before update of deleted_at on public.production_plans
for each row execute function public.mark_cancelled_plan_deleted();
revoke execute on function public.mark_cancelled_plan_deleted() from public, anon, authenticated;
