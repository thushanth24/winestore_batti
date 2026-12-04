-- The manager queue listens for inserts/updates on sale_transactions. Reassert
-- publication membership for projects where the earlier realtime migration
-- was not applied during deployment.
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

