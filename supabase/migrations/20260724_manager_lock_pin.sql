-- Manager tab-lock PIN
--
-- Locks the "Products" and "Report" tabs on the Manager Console behind a PIN.
-- Only admins / super_admins can set the PIN (from the admin dashboard). The
-- manager never reads the raw PIN — the client verifies through a
-- SECURITY DEFINER RPC so the value is never exposed to the manager role.
--
-- Run this in the Supabase SQL editor (or `supabase db push`) for the
-- regal-wine project, then regenerate types if desired.

-- Key/value store for small app-wide settings.
create table if not exists public.app_settings (
  key        text primary key,
  value      text,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id)
);

alter table public.app_settings enable row level security;

-- Only admins may read raw settings directly. Managers verify the PIN through
-- the RPC below and never select from this table.
drop policy if exists "app_settings admin read" on public.app_settings;
create policy "app_settings admin read" on public.app_settings
  for select
  using (
    exists (
      select 1 from public.profiles p
      where p.id = auth.uid() and p.role in ('admin', 'super_admin')
    )
  );

-- Set / update the manager lock PIN. Admins only.
create or replace function public.set_manager_lock_pin(p_pin text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.role in ('admin', 'super_admin')
  ) then
    raise exception 'Only admins can set the manager lock PIN';
  end if;

  if p_pin is null or btrim(p_pin) !~ '^[0-9]{4,8}$' then
    raise exception 'PIN must be 4 to 8 digits';
  end if;

  insert into public.app_settings (key, value, updated_at, updated_by)
  values ('manager_lock_pin', btrim(p_pin), now(), auth.uid())
  on conflict (key)
  do update set value = excluded.value, updated_at = now(), updated_by = auth.uid();
end;
$$;

-- Whether a manager lock PIN is currently configured.
create or replace function public.manager_lock_pin_is_set()
returns boolean
language sql
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.app_settings
    where key = 'manager_lock_pin' and coalesce(btrim(value), '') <> ''
  );
$$;

-- Verify a PIN entered on the manager side. Returns true when it matches, or
-- when no PIN has been configured yet (so the console is never locked out
-- before an admin sets one).
create or replace function public.verify_manager_lock_pin(p_pin text)
returns boolean
language sql
security definer
set search_path = public
as $$
  select coalesce(
    (
      select btrim(value) = btrim(p_pin)
      from public.app_settings
      where key = 'manager_lock_pin'
        and coalesce(btrim(value), '') <> ''
    ),
    true
  );
$$;

grant execute on function public.set_manager_lock_pin(text) to authenticated;
grant execute on function public.manager_lock_pin_is_set() to authenticated;
grant execute on function public.verify_manager_lock_pin(text) to authenticated;
