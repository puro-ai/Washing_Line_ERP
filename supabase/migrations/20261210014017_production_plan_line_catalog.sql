create table public.production_plan_lines (
  code text primary key check (code ~ '^[A-Z][A-Z0-9-]{0,11}$')
);

insert into public.production_plan_lines(code) values ('WL1'), ('WL2');

alter table public.production_plan_lines enable row level security;
revoke all on public.production_plan_lines from public, anon, authenticated;
grant select, insert on public.production_plan_lines to authenticated;
create policy plan_lines_read on public.production_plan_lines for select to authenticated
  using ((select public.my_role()) in ('admin','supervisor','production'));
create policy plan_lines_add on public.production_plan_lines for insert to authenticated
  with check ((select public.my_role()) in ('admin','supervisor'));

alter table public.production_plans
  add constraint production_plans_registered_line foreign key (line) references public.production_plan_lines(code),
  drop constraint production_plans_line_check;
