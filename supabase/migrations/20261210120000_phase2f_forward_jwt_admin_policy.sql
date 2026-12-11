-- FASE 2F — Forward migration de policy admin JWT para public.payment_events
--
-- PREPARED_NOT_APPLIED: este archivo es local y no debe aplicarse en producción
-- sin la autorización y ventana operativa correspondientes.
--
-- Depende de:
--   - 20261125100000_phase2f_payment_events_privilege_hotfix.sql ya aplicado.
--   - public.security_platform_admin() existente y ejecutable por authenticated.
--
-- Objetivo:
--   1) Retirar por nombre exacto las seis policies cliente legacy de payment_events.
--   2) No retirar policies desconocidas por coincidencia de expresiones: si una
--      policy cliente inesperada permanece, el postcheck aborta la transacción.
--   3) Crear una única policy SELECT admin basada en el JWT firmado.
--
-- No modifica grants, datos, RLS, funciones, triggers ni tablas distintas de
-- public.payment_events. No reemplaza la remediación ACL de 20261204120000.

BEGIN;

DO $$
DECLARE
  v_policy record;
BEGIN
  IF to_regclass('public.payment_events') IS NULL THEN
    RAISE EXCEPTION 'public.payment_events must exist before applying the Phase 2F forward JWT policy';
  END IF;

  IF to_regprocedure('public.security_platform_admin()') IS NULL THEN
    RAISE EXCEPTION 'public.security_platform_admin() must exist before applying the Phase 2F forward JWT policy';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_proc p
    WHERE p.oid = to_regprocedure('public.security_platform_admin()')
      AND p.pronargs = 0
      AND p.prorettype = 'pg_catalog.bool'::regtype
      AND p.provolatile IN ('s', 'i')
      AND NOT p.prosecdef
  ) THEN
    RAISE EXCEPTION 'public.security_platform_admin() must be a non-definer stable/immutable boolean function before applying the Phase 2F forward JWT policy';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = 'payment_events'
      AND c.relrowsecurity
  ) THEN
    RAISE EXCEPTION 'RLS must be enabled on public.payment_events before applying the Phase 2F forward JWT policy';
  END IF;

  IF to_regrole('authenticated') IS NULL THEN
    RAISE EXCEPTION 'role authenticated must exist before applying the Phase 2F forward JWT policy';
  END IF;

  IF to_regrole('anon') IS NULL THEN
    RAISE EXCEPTION 'role anon must exist before applying the Phase 2F forward JWT policy';
  END IF;

  IF NOT has_function_privilege(
    'authenticated',
    'public.security_platform_admin()',
    'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'authenticated must have EXECUTE on public.security_platform_admin() before applying the Phase 2F forward JWT policy';
  END IF;

  -- La ACL cliente debe estar ya cerrada por el hotfix. Esta migración no la
  -- modifica: si el estado real difiere, aborta para revisión manual.
  IF NOT has_table_privilege('authenticated', 'public.payment_events', 'SELECT') THEN
    RAISE EXCEPTION 'authenticated must already have SELECT on public.payment_events before applying the Phase 2F forward JWT policy';
  END IF;

  IF has_table_privilege('authenticated', 'public.payment_events', 'INSERT')
     OR has_table_privilege('authenticated', 'public.payment_events', 'UPDATE')
     OR has_table_privilege('authenticated', 'public.payment_events', 'DELETE')
     OR has_table_privilege('authenticated', 'public.payment_events', 'TRUNCATE')
     OR has_table_privilege('authenticated', 'public.payment_events', 'REFERENCES')
     OR has_table_privilege('authenticated', 'public.payment_events', 'TRIGGER')
     OR has_table_privilege('authenticated', 'public.payment_events', 'MAINTAIN') THEN
    RAISE EXCEPTION 'authenticated must not have write, TRUNCATE, REFERENCES, TRIGGER, or MAINTAIN on public.payment_events';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM unnest(ARRAY[
      'SELECT', 'INSERT', 'UPDATE', 'DELETE',
      'TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN'
    ]) AS privilege(name)
    WHERE has_table_privilege('anon', 'public.payment_events', privilege.name)
  ) THEN
    RAISE EXCEPTION 'anon must not have any privilege on public.payment_events before applying the Phase 2F forward JWT policy';
  END IF;

  IF NOT has_table_privilege('service_role', 'public.payment_events', 'SELECT')
     OR NOT has_table_privilege('service_role', 'public.payment_events', 'INSERT') THEN
    RAISE EXCEPTION 'service_role must retain SELECT and INSERT on public.payment_events';
  END IF;

  -- Fuerza el deparseo schema-qualified de la función de autoridad.
  PERFORM set_config('search_path', 'pg_catalog', true);

  -- Retira exclusivamente las seis policies permissive autorizadas por nombre.
  -- No elimina policies desconocidas por coincidencia de expresiones. Si queda
  -- una policy cliente inesperada, el postcheck aborta y revierte la transacción.
  FOR v_policy IN
    SELECT p.polname
    FROM pg_policy p
    WHERE p.polrelid = 'public.payment_events'::regclass
      AND p.polpermissive
      AND p.polname IN (
        'Admins can view all payment events',
        'Authenticated users can insert payment events',
        'Enable insert for admins',
        'Enable insert for authenticated users',
        'Enable select for admins v2',
        'Users can view their own payment events'
      )
  LOOP
    EXECUTE format('DROP POLICY %I ON public.payment_events', v_policy.polname);
  END LOOP;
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

DO $$
DECLARE
  v_authenticated_oid oid;
  v_anon_oid oid;
  v_admin_select_count integer;
  v_other_function_policy_count integer;
  v_profiles_policy_count integer;
  v_legacy_policy_count integer;
  v_other_client_select_count integer;
  v_client_write_policy_count integer;
  v_other_client_policy_count integer;
BEGIN
  SELECT r.oid
    INTO v_authenticated_oid
  FROM pg_roles r
  WHERE r.rolname = 'authenticated';

  SELECT r.oid
    INTO v_anon_oid
  FROM pg_roles r
  WHERE r.rolname = 'anon';

  PERFORM set_config('search_path', 'pg_catalog', true);

  SELECT count(*)
    INTO v_admin_select_count
  FROM pg_policy p
  WHERE p.polrelid = 'public.payment_events'::regclass
    AND p.polname = 'payment_events_admin_select'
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
      p.polname = 'payment_events_admin_select'
      AND p.polcmd = 'r'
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
    INTO v_profiles_policy_count
  FROM pg_policy p
  WHERE p.polrelid = 'public.payment_events'::regclass
    AND p.polcmd IN ('r', '*')
    AND (
      COALESCE(pg_get_expr(p.polqual, p.polrelid), '') ILIKE '%profiles%'
      OR COALESCE(pg_get_expr(p.polwithcheck, p.polrelid), '') ILIKE '%profiles%'
    );

  IF v_profiles_policy_count <> 0 THEN
    RAISE EXCEPTION 'Legacy profiles-based SELECT/ALL policies remain on public.payment_events; found %',
      v_profiles_policy_count;
  END IF;

  SELECT count(*)
    INTO v_legacy_policy_count
  FROM pg_policy p
  WHERE p.polrelid = 'public.payment_events'::regclass
    AND p.polname IN (
      'Admins can view all payment events',
      'Authenticated users can insert payment events',
      'Enable insert for admins',
      'Enable insert for authenticated users',
      'Enable select for admins v2',
      'Users can view their own payment events'
    );

  IF v_legacy_policy_count <> 0 THEN
    RAISE EXCEPTION 'Legacy client policies remain on public.payment_events; found %',
      v_legacy_policy_count;
  END IF;

  SELECT count(*)
    INTO v_other_client_select_count
  FROM pg_policy p
  WHERE p.polrelid = 'public.payment_events'::regclass
    AND p.polpermissive
    AND p.polcmd IN ('r', '*')
    AND p.polname <> 'payment_events_admin_select'
    AND (
      0::oid = ANY (p.polroles)
      OR v_authenticated_oid = ANY (p.polroles)
      OR v_anon_oid = ANY (p.polroles)
    );

  IF v_other_client_select_count <> 0 THEN
    RAISE EXCEPTION 'No permissive SELECT/ALL policy other than the JWT admin policy may apply to client roles; found %',
      v_other_client_select_count;
  END IF;

  SELECT count(*)
    INTO v_client_write_policy_count
  FROM pg_policy p
  WHERE p.polrelid = 'public.payment_events'::regclass
    AND p.polpermissive
    AND p.polcmd IN ('a', 'w', 'd', '*')
    AND (
      0::oid = ANY (p.polroles)
      OR v_authenticated_oid = ANY (p.polroles)
      OR v_anon_oid = ANY (p.polroles)
    );

  IF v_client_write_policy_count <> 0 THEN
    RAISE EXCEPTION 'No permissive write policy may apply to client roles on public.payment_events; found %',
      v_client_write_policy_count;
  END IF;

  SELECT count(*)
    INTO v_other_client_policy_count
  FROM pg_policy p
  WHERE p.polrelid = 'public.payment_events'::regclass
    AND p.polname <> 'payment_events_admin_select'
    AND (
      0::oid = ANY (p.polroles)
      OR v_authenticated_oid = ANY (p.polroles)
      OR v_anon_oid = ANY (p.polroles)
    );

  IF v_other_client_policy_count <> 0 THEN
    RAISE EXCEPTION 'Unexpected client policy remains on public.payment_events; found %',
      v_other_client_policy_count;
  END IF;
END
$$;

COMMIT;
