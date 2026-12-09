-- FASE 2F — Hotfix de privilegios de payment_events y payments
-- Aditiva e idempotente. No modifica datos, RLS, triggers ni funciones.
--
-- Objetivo:
--   1) Cerrar la escritura cliente directa sobre public.payment_events.
--   2) Conservar SELECT para authenticated únicamente si RLS ya demuestra una
--      policy SELECT exacta basada en public.security_platform_admin().
--   3) Revocar TRUNCATE cliente sobre public.payments (RLS no cubre TRUNCATE).
--
-- service_role conserva los privilegios existentes para el webhook legacy.
-- No aplica el enforcement de Phase 2F; eso queda en las migraciones 2F-2a/2F-2b.

BEGIN;

DO $$
DECLARE
  v_authenticated_oid oid;
  v_admin_select_count integer;
  v_other_function_policy_count integer;
  v_profiles_select_count integer;
BEGIN
  IF to_regclass('public.payment_events') IS NULL THEN
    RAISE EXCEPTION 'public.payment_events must exist before applying the Phase 2F privilege hotfix';
  END IF;

  IF to_regprocedure('public.security_platform_admin()') IS NULL THEN
    RAISE EXCEPTION 'public.security_platform_admin() must exist before applying the Phase 2F privilege hotfix';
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

  SELECT r.oid
    INTO v_authenticated_oid
  FROM pg_roles r
  WHERE r.rolname = 'authenticated';

  IF v_authenticated_oid IS NULL THEN
    RAISE EXCEPTION 'role authenticated must exist before applying the Phase 2F privilege hotfix';
  END IF;

  -- Fuerza el deparseo schema-qualified de la función de autoridad.
  PERFORM set_config('search_path', 'pg_catalog', true);

  SELECT count(*)
    INTO v_admin_select_count
  FROM pg_policy p
  WHERE p.polrelid = 'public.payment_events'::regclass
    AND p.polcmd = 'r'
    AND p.polpermissive
    AND p.polroles = ARRAY[v_authenticated_oid]
    AND p.polwithcheck IS NULL
    AND regexp_replace(
          COALESCE(pg_get_expr(p.polqual, p.polrelid), ''),
          '\s+', '', 'g'
        ) ~ '^\(*public\.security_platform_admin\(\)\)*$';

  IF v_admin_select_count <> 1 THEN
    RAISE EXCEPTION 'Exactly one permissive SELECT policy TO authenticated USING (public.security_platform_admin()) is required on public.payment_events; found %',
      v_admin_select_count;
  END IF;

  SELECT count(*)
    INTO v_other_function_policy_count
  FROM pg_policy p
  WHERE p.polrelid = 'public.payment_events'::regclass
    AND (
      COALESCE(pg_get_expr(p.polqual, p.polrelid), '') ILIKE '%security_platform_admin%'
      OR COALESCE(pg_get_expr(p.polwithcheck, p.polrelid), '') ILIKE '%security_platform_admin%'
    )
    AND NOT (
      p.polcmd = 'r'
      AND p.polpermissive
      AND p.polroles = ARRAY[v_authenticated_oid]
      AND p.polwithcheck IS NULL
      AND regexp_replace(
            COALESCE(pg_get_expr(p.polqual, p.polrelid), ''),
            '\s+', '', 'g'
          ) ~ '^\(*public\.security_platform_admin\(\)\)*$'
    );

  IF v_other_function_policy_count <> 0 THEN
    RAISE EXCEPTION 'No other policy on public.payment_events may use security_platform_admin(); found % unexpected policies',
      v_other_function_policy_count;
  END IF;

  SELECT count(*)
    INTO v_profiles_select_count
  FROM pg_policy p
  WHERE p.polrelid = 'public.payment_events'::regclass
    AND p.polcmd IN ('r', '*')
    AND (
      COALESCE(pg_get_expr(p.polqual, p.polrelid), '') ILIKE '%profiles%'
      OR COALESCE(pg_get_expr(p.polwithcheck, p.polrelid), '') ILIKE '%profiles%'
    );

  IF v_profiles_select_count <> 0 THEN
    RAISE EXCEPTION 'Legacy profiles-based SELECT policies must be removed from public.payment_events before granting authenticated SELECT; found %',
      v_profiles_select_count;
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
