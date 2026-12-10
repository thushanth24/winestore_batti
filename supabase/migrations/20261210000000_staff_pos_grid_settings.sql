create or replace function public.get_staff_pos_grid()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select s.value::jsonb
  from public.app_settings s
  where s.key = 'staff_pos_grid'
    and exists (
      select 1 from public.profiles p
      where p.id = auth.uid() and p.is_active and p.role in ('staff', 'admin', 'super_admin')
    );
$$;

create or replace function public.set_staff_pos_grid(p_columns integer, p_rows integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.is_active and p.role in ('admin', 'super_admin')
  ) then
    raise exception 'Only active administrators can change the staff POS grid' using errcode = '42501';
  end if;

  if p_columns is null and p_rows is null then
    delete from public.app_settings where key = 'staff_pos_grid';
    return;
  end if;

  if p_columns is null or p_columns not between 1 and 8
    or p_rows is null or p_rows not between 1 and 12 then
    raise exception 'Choose 1 to 8 columns and 1 to 12 rows' using errcode = '22023';
  end if;

  insert into public.app_settings (key, value, updated_at, updated_by)
  values ('staff_pos_grid', jsonb_build_object('columns', p_columns, 'rows', p_rows)::text, now(), auth.uid())
  on conflict (key) do update
    set value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by;
end;
$$;

revoke all on function public.get_staff_pos_grid() from public, anon;
revoke all on function public.set_staff_pos_grid(integer, integer) from public, anon;
grant execute on function public.get_staff_pos_grid() to authenticated;
grant execute on function public.set_staff_pos_grid(integer, integer) to authenticated;
