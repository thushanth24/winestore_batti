import { useCallback, useEffect, useState } from 'react';
import { TransactionCorrectionDialog, type CorrectionDrawer } from '@/components/manager/TransactionCorrectionDialog';
import { supabase } from '@/integrations/supabase/client';
import '@/types/supabase_rpc';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { useToast } from '@/hooks/use-toast';
import { useDashboardPageSize } from '@/hooks/useDashboardPageSize';
import { usePagination } from '@/hooks/usePagination';
import { PaginationControls } from '@/components/ui/PaginationControls';

interface TransactionRow {
  id: string;
  sale_date: string;
  kind: string;
  total: number;
  payment_method: string | null;
  correction_state: string;
  cashier_session_id: string | null;
}

export default function TransactionCorrectionsPage() {
  const [rows, setRows] = useState<TransactionRow[]>([]);
  const [target, setTarget] = useState<TransactionRow | null>(null);
  const [drawers, setDrawers] = useState<CorrectionDrawer[]>([]);
  const { toast } = useToast();
  const { compact, pageSize } = useDashboardPageSize(12, 305, 85);
  const { currentData, currentPage, totalPages, goToPage, canGoNext, canGoPrevious, sizeControl } =
    usePagination({ data: rows, itemsPerPage: pageSize });

  const load = useCallback(async () => {
    const [{ data, error }, activeDrawers] = await Promise.all([
      supabase.from('sale_transactions')
        .select('id,sale_date,kind,total,payment_method,correction_state,cashier_session_id')
        .eq('status', 'completed')
        .not('kind', 'in', '(reversal,damage)')
        .order('created_at', { ascending: false })
        .limit(200),
      supabase.from('cashier_sessions')
        .select('id,opened_at,daily_drawer_date,cashier:profiles!cashier_sessions_cashier_id_fkey(full_name),terminal:pos_terminals(label)')
        .eq('status', 'active')
        .order('opened_at')
        .overrideTypes<CorrectionDrawer[], { merge: false }>(),
    ]);

    if (error) {
      toast({ title: 'Could not load transactions', description: error.message, variant: 'destructive' });
      return;
    }
    setRows((data || []) as TransactionRow[]);
    setDrawers(activeDrawers.data || []);
    if (activeDrawers.error) {
      toast({ title: 'Could not load open drawers', description: activeDrawers.error.message, variant: 'destructive' });
    }
  }, [toast]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className={compact ? "space-y-3" : "space-y-6"}>
      <div>
        <h1 className="text-3xl font-bold">Transaction Corrections</h1>
        <p className="text-muted-foreground">Review sold items, returns, empty bottles and payments before editing or cancelling a bill.</p>
      </div>
      <Card>
        <CardHeader><CardTitle>Completed transactions</CardTitle></CardHeader>
        <CardContent>
          <Table>
            <TableHeader><TableRow><TableHead>Date</TableHead><TableHead>ID</TableHead><TableHead>Kind</TableHead><TableHead>Payment</TableHead><TableHead>Total</TableHead><TableHead>Status</TableHead><TableHead /></TableRow></TableHeader>
            <TableBody>
              {(compact ? currentData : rows).map(row => (
                <TableRow key={row.id}>
                  <TableCell>{row.sale_date}</TableCell>
                  <TableCell className="font-mono text-xs">{row.id.slice(0, 8)}</TableCell>
                  <TableCell>{row.kind}</TableCell>
                  <TableCell>{row.payment_method === 'bank_transfer' ? 'Bank transfer' : row.payment_method || '--'}</TableCell>
                  <TableCell>Rs {Number(row.total).toFixed(2)}</TableCell>
                  <TableCell>{row.correction_state}</TableCell>
                  <TableCell><Button size="sm" variant="outline" onClick={() => setTarget(row)}>View transaction</Button></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {compact && (
            <div className="mt-2">
              <PaginationControls compact
                currentPage={currentPage}
                totalPages={totalPages}
                onPageChange={goToPage}
                canGoNext={canGoNext}
                canGoPrevious={canGoPrevious}
                sizeControl={sizeControl}
              />
            </div>
          )}
        </CardContent>
      </Card>
      {target && <TransactionCorrectionDialog key={target.id} transaction={target} drawers={drawers}
        onClose={() => setTarget(null)} onSaved={() => { setTarget(null); void load(); }} />}
    </div>
  );
}
