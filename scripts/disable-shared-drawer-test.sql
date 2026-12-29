-- Restore terminal-specific drawers after multi-device testing.
BEGIN;
SET LOCAL lock_timeout = '5s';

DROP TRIGGER IF EXISTS enable_shared_drawer_for_new_staff_session ON public.cashier_sessions;
DROP FUNCTION IF EXISTS public.enable_shared_drawer_for_new_staff_session();

UPDATE public.cashier_sessions
SET multi_terminal_test_until = NULL
WHERE multi_terminal_test_until IS NOT NULL;

COMMIT;
