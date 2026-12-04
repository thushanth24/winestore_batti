-- Adds the 'manager' role. Kept in its own migration because a new enum value
-- cannot be used in the same transaction that adds it.
ALTER TYPE public.user_role ADD VALUE IF NOT EXISTS 'manager';
