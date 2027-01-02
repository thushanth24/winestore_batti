import { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Trash2 } from 'lucide-react';
import { PurchaseGrn, type PurchaseDraftRecord } from '@/components/manager/PurchaseGrn';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { useAuth } from '@/hooks/useAuth';
import { supabase } from '@/integrations/supabase/client';
import { readAllPurchasingRows } from '@/lib/purchasing';

const draftDate = new Intl.DateTimeFormat('en-LK', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Colombo' });

export function SavedPurchaseDrafts({ active, onInvoiceSaved }: { active: boolean; onInvoiceSaved: () => void }) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [opened, setOpened] = useState<PurchaseDraftRecord | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const deleting = useRef(false);
  const queryKey = ['purchase-grn-drafts', user?.id];
  const drafts = useQuery({
    queryKey,
    enabled: active && Boolean(user),
    queryFn: () => readAllPurchasingRows<PurchaseDraftRecord>((from, to) => supabase.from('purchase_grn_drafts')
      .select('id,revision,updated_at,data').is('saved_invoice', null)
      .order('updated_at', { ascending: false }).order('id').range(from, to)
      .overrideTypes<PurchaseDraftRecord[], { merge: false }>()),
  });

  async function deleteDraft(draft: PurchaseDraftRecord) {
    if (deleting.current) return;
    deleting.current = true;
    setDeletingId(draft.id);
    setError('');
    try {
      const { error: failure } = await supabase.rpc('delete_purchase_grn_draft', {
        p_id: draft.id, p_expected_revision: draft.revision,
      });
      if (failure) throw failure;
      queryClient.setQueryData<PurchaseDraftRecord[]>(queryKey, current => current?.filter(row => row.id !== draft.id));
      void queryClient.invalidateQueries({ queryKey });
    } catch (failure) {
      const problem = failure as { message?: string; code?: string };
      setError(problem?.message ?? 'Could not delete the purchase draft.');
      if (problem?.code === '40001') void drafts.refetch();
    } finally {
      deleting.current = false;
      setDeletingId(null);
    }
  }

  if (opened) return <PurchaseGrn key={opened.id} initialRecord={opened} closeLabel="Back to saved drafts"
    onClose={() => setOpened(null)} onInvoiceSaved={() => { setOpened(null); onInvoiceSaved(); }} />;

  return <Card>
    {drafts.isPending ? <p role="status" className="p-4 text-sm text-muted-foreground">Loading saved drafts…</p>
      : drafts.isError ? <div className="flex flex-wrap items-center gap-2 p-4 text-sm">
        <p role="alert">Could not load saved drafts.</p>
        <Button type="button" size="sm" variant="outline" onClick={() => void drafts.refetch()}>Retry</Button>
      </div> : !drafts.data.length ? <p className="p-4 text-sm text-muted-foreground">No saved purchase drafts.</p> : (
        <ul className="divide-y px-4">
          {drafts.data.map(draft => (
            <li key={draft.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
              <div className="min-w-0">
                <p className="break-words text-sm font-medium">{draft.data.supplierName || 'Supplier not selected'}
                  {draft.data.invoiceNumber && ` · ${draft.data.invoiceNumber}`}</p>
                <p className="text-xs text-muted-foreground">
                  {draft.data.lines.length} {draft.data.lines.length === 1 ? 'item' : 'items'} · {draftDate.format(new Date(draft.updated_at))}
                </p>
              </div>
              <div className="flex gap-2">
                <Button type="button" size="sm" variant="outline" disabled={deletingId !== null}
                  onClick={() => { setOpened(draft); setError(''); }}>Open</Button>
                <Button type="button" size="sm" variant="outline" disabled={deletingId !== null} className="text-destructive"
                  data-confirm-action="Delete draft" data-confirm-variant="destructive"
                  data-confirm-description="This will permanently remove the saved purchase draft."
                  onClick={() => void deleteDraft(draft)}>
                  <Trash2 className="h-4 w-4" />{deletingId === draft.id ? 'Deleting…' : 'Delete'}
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    {error && <p role="alert" className="px-4 pb-3 text-sm text-destructive">{error}</p>}
  </Card>;
}
