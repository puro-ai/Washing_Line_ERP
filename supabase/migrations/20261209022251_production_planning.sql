create table public.production_plans (
  id uuid primary key default gen_random_uuid(),
  line text not null check (line in ('WL1', 'WL2')),
  customer text not null check (char_length(customer) between 1 and 120),
  material text not null check (char_length(material) between 1 and 120),
  start_date date not null,
  end_date date not null check (end_date >= start_date),
  shift text check (shift in ('Day', 'Night')),
  start_time time,
  end_time time,
  loading_mt numeric(10,3) not null check (loading_mt > 0),
  target_fg_mt numeric(10,3) not null check (target_fg_mt >= 0),
  remarks text not null default '' check (char_length(remarks) <= 1000),
  status text not null default 'Scheduled' check (status in ('Scheduled','In Progress','Completed','Cancelled')),
  actual_loading_mt numeric(10,3) check (actual_loading_mt >= 0),
  actual_fg_mt numeric(10,3) check (actual_fg_mt >= 0),
  updated_at timestamptz not null default clock_timestamp(),
  check (end_date > start_date or start_time is null or end_time is null or end_time > start_time)
);
create index production_plans_dates on public.production_plans(start_date, end_date);

create table public.production_plan_downtime (
  id uuid primary key default gen_random_uuid(),
  plan_id uuid not null references public.production_plans(id),
  started_at timestamptz not null,
  ended_at timestamptz check (ended_at > started_at),
  reason text not null check (char_length(reason) between 1 and 300)
);
create index production_plan_downtime_plan on public.production_plan_downtime(plan_id);

alter table public.production_plans enable row level security;
alter table public.production_plan_downtime enable row level security;
revoke all on public.production_plans, public.production_plan_downtime from public, anon, authenticated;
grant select, insert on public.production_plans, public.production_plan_downtime to authenticated;
grant update(line, customer, material, start_date, end_date, shift, start_time, end_time, loading_mt, target_fg_mt, remarks, status, actual_loading_mt, actual_fg_mt) on public.production_plans to authenticated;
grant update(ended_at) on public.production_plan_downtime to authenticated;

create policy plans_read on public.production_plans for select to authenticated
  using ((select public.my_role()) in ('admin','supervisor','production'));
create policy plans_create on public.production_plans for insert to authenticated
  with check ((select public.my_role()) in ('admin','supervisor'));
create policy plans_update on public.production_plans for update to authenticated
  using ((select public.my_role()) in ('admin','supervisor','production'))
  with check ((select public.my_role()) in ('admin','supervisor','production'));

create policy plan_downtime_read on public.production_plan_downtime for select to authenticated
  using ((select public.my_role()) in ('admin','supervisor','production'));
create policy plan_downtime_create on public.production_plan_downtime for insert to authenticated
  with check ((select public.my_role()) in ('admin','supervisor','production')
    and exists (select 1 from public.production_plans p where p.id = plan_id and p.status <> 'Cancelled'));
create policy plan_downtime_update on public.production_plan_downtime for update to authenticated
  using ((select public.my_role()) in ('admin','supervisor','production') and ended_at is null)
  with check ((select public.my_role()) in ('admin','supervisor','production') and ended_at is not null);

create function public.normalize_production_plan() returns trigger
language plpgsql set search_path = ''
as $$
begin
  new.customer := upper(btrim(new.customer));
  new.material := upper(btrim(new.material));
  new.remarks := upper(btrim(new.remarks));
  if tg_op = 'UPDATE' and public.my_role() = 'production' then
    if old.status = 'Cancelled' or new.status = 'Cancelled'
       or (to_jsonb(new) - array['status','actual_loading_mt','actual_fg_mt'])
          is distinct from (to_jsonb(old) - array['status','actual_loading_mt','actual_fg_mt']) then
      raise exception 'Only managers can change or cancel the schedule.' using errcode = '42501';
    end if;
  end if;
  new.updated_at := clock_timestamp();
  return new;
end;
$$;

create function public.normalize_production_downtime() returns trigger
language plpgsql set search_path = ''
as $$
begin
  new.reason := upper(btrim(new.reason));
  return new;
end;
$$;

create trigger normalize_plan before insert or update on public.production_plans
for each row execute function public.normalize_production_plan();
create trigger normalize_plan_downtime before insert on public.production_plan_downtime
for each row execute function public.normalize_production_downtime();

create trigger audit_production_plan after insert or update on public.production_plans
for each row execute function public.audit_row_change();
create trigger audit_production_plan_downtime after insert or update on public.production_plan_downtime
for each row execute function public.audit_row_change();

alter publication supabase_realtime add table public.production_plans, public.production_plan_downtime;
