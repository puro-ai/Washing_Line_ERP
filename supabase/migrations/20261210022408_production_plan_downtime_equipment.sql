alter table public.production_plan_downtime
  add column equipment text check (equipment is null or char_length(btrim(equipment)) between 1 and 120);
