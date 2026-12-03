-- FASE 2F — Policy admin JWT para public.payment_events
-- Aditiva e idempotente. No modifica datos, grants, triggers ni funciones.
--
-- Objetivo:
--   1) Reemplazar las policies admin legacy basadas en profiles por la
--      autoridad firmada de public.security_platform_admin().
--   2) Dejar una única policy SELECT para authenticated basada en JWT.
--
-- Orden operativo:
--   1. Bootstrap de payment_events.
--   2. Esta policy.
--   3. Hotfix de privilegios.
--   4. 2F-2a / backend RPC / 2F-2b.

BEGIN;

DO $$
DECLARE
  v_policy record;
BEGIN
  IF to_regclass('public.payment_events') IS NULL THEN
    RAISE EXCEPTION 'public.payment_events must exist before applying the Phase 2F JWT admin policy';
  END IF;

  IF to_regprocedure('public.security_platform_admin()') IS NULL THEN
    RAISE EXCEPTION 'public.security_platform_admin() must exist before applying the Phase 2F JWT admin policy';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = 'payment_events'
      AND c.relrowsecurity
  ) THEN
    RAISE EXCEPTION 'RLS must be enabled on public.payment_events before applying the Phase 2F JWT admin policy';
  END IF;

  -- Elimina policies SELECT/ALL legacy que dependan de profiles. Los nombres
  -- conocidos se incluyen para cubrir policies sin expresión visible.
  FOR v_policy IN
    SELECT p.polname
    FROM pg_policy p
    WHERE p.polrelid = 'public.payment_events'::regclass
      AND p.polcmd IN ('r', '*')
      AND (
        p.polname IN (
          'Enable select for admins v2',
          'Admins can view all payment events'
        )
        OR COALESCE(pg_get_expr(p.polqual, p.polrelid), '') ILIKE '%profiles%'
        OR COALESCE(pg_get_expr(p.polwithcheck, p.polrelid), '') ILIKE '%profiles%'
      )
  LOOP
    EXECUTE format('DROP POLICY %I ON public.payment_events', v_policy.polname);
  END LOOP;

  IF EXISTS (
    SELECT 1
    FROM pg_policy p
    WHERE p.polrelid = 'public.payment_events'::regclass
      AND p.polcmd IN ('r', '*')
      AND (
        COALESCE(pg_get_expr(p.polqual, p.polrelid), '') ILIKE '%profiles%'
        OR COALESCE(pg_get_expr(p.polwithcheck, p.polrelid), '') ILIKE '%profiles%'
      )
  ) THEN
    RAISE EXCEPTION 'legacy profiles-based SELECT policies remain on public.payment_events';
  END IF;
END
$$;

DROP POLICY IF EXISTS payment_events_admin_select ON public.payment_events;

CREATE POLICY payment_events_admin_select
  ON public.payment_events
  FOR SELECT
  TO authenticated
  USING (public.security_platform_admin());

COMMENT ON POLICY payment_events_admin_select ON public.payment_events IS
  'Lectura admin de payment_events basada exclusivamente en app_metadata.role del JWT firmado.';

COMMIT;
