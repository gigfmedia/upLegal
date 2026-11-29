-- FASE 2F — Hotfix de privilegios de payment_events y payments
-- Aditiva e idempotente. No modifica datos, RLS, triggers ni funciones.
--
-- Objetivo:
--   1) Cerrar la escritura cliente directa sobre public.payment_events.
--   2) Conservar SELECT para authenticated únicamente si RLS ya demuestra una
--      policy de administrador basada en profiles.user_id.
--   3) Revocar TRUNCATE cliente sobre public.payments (RLS no cubre TRUNCATE).
--
-- service_role conserva los privilegios existentes para el webhook legacy.
-- No aplica el enforcement de Phase 2F; eso queda en las migraciones 2F-2a/2F-2b.

BEGIN;

DO $$
DECLARE
  v_has_profiles_user_id boolean;
  v_has_admin_select_policy boolean;
BEGIN
  IF to_regclass('public.payment_events') IS NULL THEN
    RAISE EXCEPTION 'public.payment_events must exist before applying the Phase 2F privilege hotfix';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = 'payment_events'
      AND c.relrowsecurity
  ) THEN
    RAISE EXCEPTION 'RLS must be enabled on public.payment_events before granting authenticated SELECT';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'profiles'
      AND column_name = 'user_id'
  ) INTO v_has_profiles_user_id;

  IF NOT v_has_profiles_user_id THEN
    RAISE EXCEPTION 'public.profiles.user_id is required to prove admin SELECT access before granting authenticated SELECT';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'payment_events'
      AND cmd = 'SELECT'
      AND 'authenticated' = ANY (roles)
      AND qual ILIKE '%profiles.user_id%'
      AND qual ILIKE '%auth.uid()%'
      AND qual ILIKE '%admin%'
  ) INTO v_has_admin_select_policy;

  IF NOT v_has_admin_select_policy THEN
    RAISE EXCEPTION 'No authenticated admin SELECT policy on public.payment_events uses profiles.user_id and auth.uid(); refusing to grant SELECT';
  END IF;
END
$$;

-- Clientes: sin INSERT/UPDATE/DELETE/TRUNCATE/REFERENCES/TRIGGER.
-- authenticated conserva SELECT solo bajo la RLS de administrador ya validada.
REVOKE ALL ON TABLE public.payment_events FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.payment_events TO authenticated;

-- TRUNCATE no pasa por RLS. Se revoca solo ese privilegio; el resto de grants
-- de payments queda intacto para no romper flujos existentes.
REVOKE TRUNCATE ON TABLE public.payments FROM PUBLIC, anon, authenticated;

COMMENT ON TABLE public.payment_events IS
  'Eventos de pago. Escritura cliente revocada por el hotfix Phase 2F; service_role conserva acceso para el webhook legacy.';

COMMIT;
