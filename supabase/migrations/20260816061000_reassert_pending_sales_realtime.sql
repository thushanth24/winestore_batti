-- The manager approval queue depends on postgres_changes events from pending
-- sale transactions. Reassert publication membership for environments whose
-- earlier realtime migration was skipped or applied out of order.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'sale_transactions'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.sale_transactions;
  END IF;
END $$;

