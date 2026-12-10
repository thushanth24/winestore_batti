import { supabase } from '@/integrations/supabase/client';

export const POS_GRID_MAX_COLUMNS = 8;
export const POS_GRID_MAX_ROWS = 12;

export interface StaffPOSGrid {
  columns: number;
  rows: number;
}

export async function loadStaffPOSGrid(): Promise<StaffPOSGrid | null> {
  const { data, error } = await supabase.rpc('get_staff_pos_grid');
  if (error) throw error;
  return data;
}

export async function saveStaffPOSGrid(grid: StaffPOSGrid | null) {
  const { error } = await supabase.rpc('set_staff_pos_grid', {
    p_columns: grid?.columns ?? null,
    p_rows: grid?.rows ?? null,
  });
  if (error) throw error;
}
