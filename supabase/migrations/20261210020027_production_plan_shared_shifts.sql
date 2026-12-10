alter table public.production_plans
  drop constraint production_plans_shift_check,
  add constraint production_plans_shift_check check (shift in ('Day','Night','Both'));
