import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import '@/types/supabase_rpc';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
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
}

export default function TransactionCorrectionsPage() {
  const [rows, setRows] = useState<TransactionRow[]>([]);
  const [target, setTarget] = useState<TransactionRow | null>(null);
  const [reason, setReason] = useState('');
  const [correctionType, setCorrectionType] = useState<'reversal' | 'correction'>('reversal');
  const [replacementId, setReplacementId] = useState('');
  const [posting, setPosting] = useState(false);
  const submitting = useRef(false);
  const { toast } = useToast();
  const { compact, pageSize } = useDashboardPageSize(12, 305, 85);
  const { currentData, currentPage, totalPages, goToPage, canGoNext, canGoPrevious } =
    usePagination({ data: rows, itemsPerPage: pageSize });

  const load = useCallback(async () => {
    const { data, error } = await supabase
      .from('sale_transactions')
      .select('id,sale_date,kind,total,payment_method,correction_state')
      .eq('status', 'completed')
      .not('kind', 'in', '(reversal,damage)')
      .order('created_at', { ascending: false })
      .limit(200);

    if (error) {
      toast({ title: 'Could not load transactions', description: error.message, variant: 'destructive' });
      return;
    }
    setRows((data || []) as TransactionRow[]);
  }, [toast]);

  useEffect(() => {
    void load();
  }, [load]);

  function selectTransaction(transaction: TransactionRow | null) {
    setTarget(transaction);
    setReason('');
    setReplacementId('');
    setCorrectionType('reversal');
  }

  const correct = async () => {
    if (!target || submitting.current) return;
    submitting.current = true;
    setPosting(true);
    try {
      const { error } = await supabase.rpc('reverse_completed_transaction', {
        p_original_transaction_id: target.id,
        p_reason: reason.trim(),
        p_correction_type: correctionType,
        p_replacement_transaction_id: correctionType === 'correction' ? replacementId.trim() : null,
      });
      if (error) throw error;

      toast({ title: 'Transaction corrected', description: 'The original is preserved and linked to its reversal.' });
      selectTransaction(null);
      await load();
    } catch (error) {
      toast({ title: 'Correction failed', description: (error as { message?: string }).message, variant: 'destructive' });
    } finally {
      submitting.current = false;
      setPosting(false);
    }
  };

  return (
    <div className={compact ? "space-y-3" : "space-y-6"}>
      <div>
        <h1 className="text-3xl font-bold">Transaction Corrections</h1>
        <p className="text-muted-foreground">Create traceable reversals without changing original bills</p>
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
                  <TableCell>{row.payment_method || '--'}</TableCell>
                  <TableCell>Rs {Number(row.total).toFixed(2)}</TableCell>
                  <TableCell>{row.correction_state}</TableCell>
                  <TableCell><Button size="sm" variant="destructive" disabled={posting || row.correction_state !== 'none'} onClick={() => selectTransaction(row)}>Correct</Button></TableCell>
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
              />
            </div>
          )}
        </CardContent>
      </Card>
      <Dialog open={Boolean(target)} onOpenChange={open => { if (!open && !submitting.current) selectTransaction(null); }}>
        <DialogContent>
          <DialogHeader><DialogTitle>Correct completed transaction</DialogTitle></DialogHeader>
          <p className="text-sm">This posts linked opposite stock and financial effects. The original bill remains unchanged.</p>
          <div className="space-y-2">
            <Label>Action</Label>
            <Select disabled={posting} value={correctionType} onValueChange={value => setCorrectionType(value as 'reversal' | 'correction')}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="reversal">Reverse only</SelectItem><SelectItem value="correction">Reverse and link replacement</SelectItem></SelectContent>
            </Select>
          </div>
          {correctionType === 'correction' && <div className="space-y-2"><Label htmlFor="correction-replacement">Completed replacement transaction ID</Label><Input id="correction-replacement" disabled={posting} value={replacementId} onChange={event => setReplacementId(event.target.value)} /></div>}
          <div className="space-y-2"><Label htmlFor="correction-reason">Required reason</Label><Input id="correction-reason" disabled={posting} value={reason} onChange={event => setReason(event.target.value)} /></div>
          <Button variant="destructive" disabled={posting || reason.trim().length < 3 || (correctionType === 'correction' && !replacementId.trim())} onClick={() => void correct()}>
            {posting ? 'Posting…' : 'Post correction'}
          </Button>
        </DialogContent>
      </Dialog>
    </div>
  );
}
