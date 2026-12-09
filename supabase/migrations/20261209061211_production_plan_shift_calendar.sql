alter table public.production_plan_downtime
  add column start_date_only boolean not null default false;

create function public.require_production_plan_shift() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.shift is null then
    raise exception 'Select Day Shift or Night Shift.' using errcode = '23514';
  end if;
  return new;
end;
$$;

create trigger require_plan_shift before insert or update of shift on public.production_plans
for each row execute function public.require_production_plan_shift();
revoke execute on function public.require_production_plan_shift() from public, anon, authenticated;
