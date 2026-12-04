-- Manual "close sales day" for the Manager Console.
--
-- When a manager closes a given business date, any still-pending (unconfirmed)
-- sale transactions dated on or before that date are rolled forward to the next
-- day, so they are counted as the next day's sales. Completed sales for the
-- closed date are left untouched.
--
-- Run this in the Supabase SQL editor (or `supabase db push`) for the
-- regal-wine project.

create or replace function public.manager_close_sales_day(p_close_date date)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_moved integer;
begin
  if not exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.role in ('manager', 'admin', 'super_admin')
  ) then
    raise exception 'Only managers can close the sales day';
  end if;

  if p_close_date is null then
    raise exception 'A close date is required';
  end if;

  -- Roll any unconfirmed sales dated on or before the closed day forward to the
  -- next day. When these are later confirmed they count as next day's sales.
  update public.sale_transactions
     set sale_date = p_close_date + 1
   where status = 'pending'
     and sale_date <= p_close_date;

  get diagnostics v_moved = row_count;
  return v_moved;
end;
$$;

grant execute on function public.manager_close_sales_day(date) to authenticated;
