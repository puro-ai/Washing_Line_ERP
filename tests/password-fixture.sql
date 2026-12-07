create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create role supabase_auth_admin nologin;
create role authenticator login noinherit password 'local-only';
grant anon, authenticated, service_role to authenticator;

create schema storage;
create table storage.objects (id integer primary key);
alter table storage.objects enable row level security;

create table public.profiles (
  id uuid primary key references auth.users(id),
  full_name text,
  email text,
  role text not null default 'production',
  status text not null default 'pending'
);
create function public.fixture_signup() returns trigger language plpgsql as $$
begin
  insert into public.profiles (id, email) values (new.id, new.email);
  return new;
end;
$$;
create trigger fixture_signup after insert on auth.users
for each row execute function public.fixture_signup();

do $$
declare name text;
begin
  foreach name in array array['audit_logs','customers','weight_presets','production_records',
    'delivery_records','resort_transactions','qc_projects','qc_project_columns','qc_files','qc_file_rows']
  loop
    execute format('create table public.%I (id integer primary key)', name);
    execute format('insert into public.%I values (1)', name);
    execute format('alter table public.%I enable row level security', name);
    execute format('create policy fixture_access on public.%I to authenticated using (true)', name);
  end loop;
end;
$$;
alter table public.profiles enable row level security;
create policy fixture_access on public.profiles to authenticated using (true);
grant select on all tables in schema public to authenticated;
grant update on public.production_records to authenticated;

-- Simulates a legacy RPC that bypasses table RLS.
create function public.fixture_erp_rpc() returns integer
language sql security definer as $$ select 27 $$;

create publication supabase_realtime for table public.production_records;
