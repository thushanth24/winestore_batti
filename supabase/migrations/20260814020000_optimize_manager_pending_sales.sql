-- Speed up the manager's full pending-queue safety refresh and the targeted
-- relationship reads used for realtime inserts.
CREATE INDEX IF NOT EXISTS sale_transactions_pending_created_at_idx
  ON public.sale_transactions (created_at)
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS sale_transaction_items_transaction_id_idx
  ON public.sale_transaction_items (transaction_id);

CREATE INDEX IF NOT EXISTS sale_transaction_bottles_transaction_id_idx
  ON public.sale_transaction_bottles (transaction_id);
