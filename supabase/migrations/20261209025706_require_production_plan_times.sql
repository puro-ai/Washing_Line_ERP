create function public.require_production_plan_times() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.start_time is null or new.end_time is null then
    raise exception 'Start Time and End Time are required.' using errcode = '23514';
  end if;
  return new;
end;
$$;

-- Keep legacy plans intact. Progress-only updates do not modify the schedule.
create trigger require_plan_times before insert or update of
  line, customer, material, start_date, end_date, shift, start_time, end_time, loading_mt, target_fg_mt, remarks
on public.production_plans
for each row execute function public.require_production_plan_times();

revoke execute on function public.require_production_plan_times() from public, anon, authenticated;
