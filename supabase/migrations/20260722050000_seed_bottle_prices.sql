-- Seed the bottle types used by the POS price picker. Quantity is zero because
-- these rows establish prices only; actual stock is added when a manager
-- confirms bottles collected through a sale.

DO $$
DECLARE
  v_user_id UUID;
BEGIN
  SELECT profile.id
  INTO v_user_id
  FROM public.profiles profile
  WHERE profile.is_active
  ORDER BY CASE profile.role::text
    WHEN 'super_admin' THEN 1
    WHEN 'admin' THEN 2
    WHEN 'manager' THEN 3
    ELSE 4
  END, profile.created_at
  LIMIT 1;

  IF v_user_id IS NULL THEN
    SELECT auth_user.id
    INTO v_user_id
    FROM auth.users auth_user
    ORDER BY auth_user.created_at
    LIMIT 1;
  END IF;

  IF v_user_id IS NULL THEN
    RAISE NOTICE 'Bottle price seed skipped because no user exists yet';
    RETURN;
  END IF;

  INSERT INTO public.bottles (
    type, unit, price, quantity, date, user_id, operation_type
  )
  SELECT
    seed.type,
    seed.unit,
    seed.price,
    0,
    CURRENT_DATE,
    v_user_id,
    'add'
  FROM (VALUES
    ('Lion Beer',       '750ML', 100.00::numeric),
    ('DCSL Large',      '750ML',  60.00::numeric),
    ('DCSL Small',      '375ML',  40.00::numeric),
    ('DCSL Beer',       '750ML', 100.00::numeric),
    ('Heineken Beer',   '625ML', 100.00::numeric),
    ('Royal Sake',      '12.5',   60.00::numeric),
    ('Gal',             '1L',     30.00::numeric),
    ('Anchor Beer',     '625ML', 100.00::numeric),
    ('Carlsberg Beer',  '625ML', 100.00::numeric),
    ('Wine Bottle',     '750ML',  60.00::numeric)
  ) AS seed(type, unit, price)
  WHERE NOT EXISTS (
    SELECT 1
    FROM public.bottles existing
    WHERE lower(existing.type) = lower(seed.type)
      AND lower(existing.unit) = lower(seed.unit)
  );
END;
$$;
