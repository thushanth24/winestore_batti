-- The manager console subscribes to postgres_changes on sale_transactions to
-- show new pending sales the instant staff submit them. That subscription only
-- receives events if the table is part of the supabase_realtime publication —
-- it never was, so the manager only saw new sales via the 60s polling fallback.
-- Add the table to the publication so submissions appear in near real time.

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'sale_transactions'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.sale_transactions;
  END IF;
END $$;

