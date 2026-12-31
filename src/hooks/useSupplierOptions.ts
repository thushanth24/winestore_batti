import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { readAllPurchasingRows } from '@/lib/purchasing';

type SupplierOption = { id: string; name: string };

export function useSupplierOptions(enabled = true) {
  return useQuery({
    queryKey: ['grn-suppliers'],
    enabled,
    queryFn: ({ signal }) => readAllPurchasingRows<SupplierOption>((from, to) =>
      supabase.from('suppliers').select('id,name').order('name').order('id').range(from, to).abortSignal(signal)),
  });
}
