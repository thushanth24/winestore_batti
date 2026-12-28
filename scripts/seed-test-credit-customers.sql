-- Run manually in the test project's Supabase SQL Editor.
-- These are opening balances for testing credit checkout and repayments.
-- Rerunning this seed leaves balances and credit limits already in use intact.

INSERT INTO public.credit_customers (id, name, credit_limit, outstanding_balance)
VALUES
  ('5306e913-50a0-46a3-aa0b-4bf68ac3dfd2', '[TEST] Harbour Cafe',        20000.00,  2500.00),
  ('9685d70b-648f-4c09-9409-66b58dcbb09e', '[TEST] Lakeview Catering',  25000.00,  8750.00),
  ('d07d85e2-40f5-4caa-88a7-423553649872', '[TEST] Riverside Hotel',   15000.00, 15000.00),
  ('ea964795-3ab6-4a3c-b516-6a6a0d6f2d53', '[TEST] Market Bistro',         NULL,  4200.00)
ON CONFLICT DO NOTHING;

SELECT name, outstanding_balance, credit_limit, is_active
FROM public.credit_customers
WHERE id IN (
  '5306e913-50a0-46a3-aa0b-4bf68ac3dfd2',
  '9685d70b-648f-4c09-9409-66b58dcbb09e',
  'd07d85e2-40f5-4caa-88a7-423553649872',
  'ea964795-3ab6-4a3c-b516-6a6a0d6f2d53'
)
ORDER BY name;
