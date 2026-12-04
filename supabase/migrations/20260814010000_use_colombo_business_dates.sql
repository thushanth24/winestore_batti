-- Timestamps remain UTC, but a transaction's business date is always the
-- calendar date at the Regal Wine shop in Sri Lanka.

ALTER TABLE public.sale_transactions
  ALTER COLUMN sale_date
  SET DEFAULT ((now() AT TIME ZONE 'Asia/Colombo')::date);

-- These online POS functions use CURRENT_DATE internally. Pin their session
-- timezone so sales between midnight and 05:30 Sri Lanka time are not assigned
-- to the previous UTC day. Offline sync already converts its captured timestamp
-- explicitly with AT TIME ZONE 'Asia/Colombo'.
ALTER FUNCTION public.pos_create_sale(JSONB, NUMERIC, UUID, JSONB)
  SET timezone TO 'Asia/Colombo';

ALTER FUNCTION public.pos_create_return(JSONB)
  SET timezone TO 'Asia/Colombo';

ALTER FUNCTION public.pos_create_exchange(JSONB, JSONB, NUMERIC, UUID, JSONB)
  SET timezone TO 'Asia/Colombo';

ALTER FUNCTION public.pos_create_bottle_purchase(JSONB)
  SET timezone TO 'Asia/Colombo';
