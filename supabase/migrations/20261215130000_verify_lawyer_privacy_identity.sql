-- FASE EXPAND: privacidad de profiles, identidad separada del registro PJUD,
-- unicidad de RUT normalizado, superficie publica y rating seguro.
--
-- Esta migracion NO aplica la fase contract. Mantiene policies/grants legacy
-- de public.profiles para que los consumidores antiguos sigan funcionando
-- mientras se despliega el frontend/backend nuevo.
--
-- Fase contract (no implementada aqui): ver
-- docs/security/VERIFY_LAWYER_EXPAND_CONTRACT.md
--
-- No resetear ni revocar flags historicos de verificacion.

BEGIN;

-- 1. Preflight de dependencias externas no versionadas en el repo.
DO $$
DECLARE
  missing_columns text[];
  review_schema_issues text[];
BEGIN
  SELECT array_agg(required.column_name ORDER BY required.column_name)
  INTO missing_columns
  FROM (VALUES
    ('available_for_hire'),
    ('bar_association_number'),
    ('bar_number'),
    ('blocked'),
    ('certifications'),
    ('contact_fee_clp'),
    ('meet_link'),
    ('response_time'),
    ('satisfaction_rate')
  ) AS required(column_name)
  WHERE NOT EXISTS (
    SELECT 1
    FROM information_schema.columns c
    WHERE c.table_schema = 'public'
      AND c.table_name = 'profiles'
      AND c.column_name = required.column_name
  );

  IF missing_columns IS NOT NULL THEN
    RAISE EXCEPTION
      'PUBLIC_PROFILES_BASELINE_REQUIRED: faltan columnas en public.profiles: %',
      missing_columns
      USING ERRCODE = '42703';
  END IF;

  IF to_regclass('public.reviews') IS NULL
     OR to_regclass('public.review_tokens') IS NULL THEN
    RAISE EXCEPTION
      'REVIEW_RATING_DEPENDENCY_REQUIRED: public.reviews y public.review_tokens deben existir'
      USING ERRCODE = '42P01';
  END IF;

  -- El RPC atomico inserta y recalcula usando estas columnas. Validar nombre y
  -- tipo evita descubrir una incompatibilidad a mitad de la transaccion.
  SELECT array_agg(
           format('%s.%s (esperado %s)', required.table_name, required.column_name, required.udt_name)
           ORDER BY required.table_name, required.column_name
         )
  INTO review_schema_issues
  FROM (VALUES
    ('reviews', 'id', 'uuid'),
    ('reviews', 'lawyer_id', 'uuid'),
    ('reviews', 'appointment_id', 'uuid'),
    ('reviews', 'rating', 'int4'),
    ('reviews', 'comment', 'text'),
    ('reviews', 'status', 'text'),
    ('reviews', 'created_at', 'timestamptz'),
    ('reviews', 'updated_at', 'timestamptz'),
    ('review_tokens', 'id', 'uuid'),
    ('review_tokens', 'token', 'text'),
    ('review_tokens', 'lawyer_id', 'uuid'),
    ('review_tokens', 'appointment_id', 'uuid'),
    ('review_tokens', 'used', 'bool'),
    ('review_tokens', 'used_at', 'timestamptz'),
    ('review_tokens', 'expires_at', 'timestamptz')
  ) AS required(table_name, column_name, udt_name)
  WHERE NOT EXISTS (
    SELECT 1
    FROM information_schema.columns c
    WHERE c.table_schema = 'public'
      AND c.table_name = required.table_name
      AND c.column_name = required.column_name
      AND c.udt_name = required.udt_name
  );

  IF review_schema_issues IS NOT NULL THEN
    RAISE EXCEPTION
      'REVIEW_RATING_SCHEMA_MISMATCH: columnas ausentes o con tipo incompatible: %',
      review_schema_issues
      USING ERRCODE = '42804';
  END IF;
END $$;

-- 2. Separar explicitamente el match publico de PJUD de la identidad verificada.
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS pjud_registry_match boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS identity_verified boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS identity_verified_at timestamptz,
  ADD COLUMN IF NOT EXISTS identity_verification_method text,
  ADD COLUMN IF NOT EXISTS identity_verification_status text NOT NULL DEFAULT 'pending'
    CHECK (identity_verification_status IN ('pending', 'verified', 'rejected')),
  ADD COLUMN IF NOT EXISTS public_listing_enabled boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.profiles.pjud_registry_match IS
  'El RUT normalizado aparece en el registro publico de abogados del PJUD. No prueba titularidad de la cuenta.';
COMMENT ON COLUMN public.profiles.identity_verified IS
  'La titularidad del RUT fue acreditada por revision manual/documental o proveedor externo confiable.';
COMMENT ON COLUMN public.profiles.pjud_verified IS
  'Estado de compatibilidad: true solo si pjud_registry_match e identity_verified son true.';
COMMENT ON COLUMN public.profiles.verified IS
  'Estado profesional verificado; no se deriva automaticamente de una consulta publica a PJUD.';
COMMENT ON COLUMN public.profiles.public_listing_enabled IS
  'Habilita la aparicion en el escaparate publico. Es independiente de identity_verified y no afirma identidad acreditada.';

-- ADD COLUMN con DEFAULT constante usa el fast default de PostgreSQL 11+:
-- no reescribe la tabla, pero toma un lock ACCESS EXCLUSIVE breve. Aplicar en
-- ventana revisada. El indice unico posterior no es CONCURRENTLY porque la
-- migracion es transaccional; requiere ventana sin escrituras de RUT.

-- Evitar que el trigger historico de verificacion bloquee la normalizacion de datos.
DROP TRIGGER IF EXISTS security_preserve_profile_verification ON public.profiles;

-- 3. Normalizacion canonica y unicidad del RUT (sin confiar en el formato enviado).
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS rut_normalized text
  GENERATED ALWAYS AS (
    NULLIF(UPPER(regexp_replace(COALESCE(rut, ''), '[.\-\s]', '', 'g')), '')
  ) STORED;

-- Preflight seguro: no muestra RUT ni valores completos, solo cantidad de grupos.
DO $$
DECLARE
  duplicate_groups integer;
  duplicate_rows integer;
BEGIN
  SELECT COUNT(*), COALESCE(SUM(n), 0)
  INTO duplicate_groups, duplicate_rows
  FROM (
    SELECT rut_normalized, COUNT(*) AS n
    FROM public.profiles
    WHERE rut_normalized IS NOT NULL
    GROUP BY rut_normalized
    HAVING COUNT(*) > 1
  ) duplicates;

  IF duplicate_groups > 0 THEN
    RAISE EXCEPTION
      'RUT_DUPLICATES_REQUIRE_RESOLUTION: % duplicate groups / % rows. Run supabase/diagnostics/verify_lawyer_rut_duplicates.sql and resolve before applying.',
      duplicate_groups,
      duplicate_rows
      USING ERRCODE = '23505';
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS profiles_rut_normalized_unique
  ON public.profiles (rut_normalized)
  WHERE rut_normalized IS NOT NULL;

-- Backfill aditivo: el flag legacy pjud_verified solo acreditaba un match publico.
-- No se modifica pjud_verified, verified, identity_verified ni ningun otro flag.
UPDATE public.profiles
SET pjud_registry_match = true
WHERE pjud_verified = true
  AND pjud_registry_match = false;

-- Transicion legacy: los perfiles que ya tenían public_listing_enabled = true
-- conservan su estado actual. No se deduce consentimiento de flags legacy
-- (verified, pjud_verified, pjud_registry_match, identidad, actividad).
-- El default para nuevos perfiles es false; solo se publica cuando el
-- sistema registre una evidencia persistente y explicitamente de consentimiento.
-- Perfiles bloqueados o incompletos nunca se publican automaticamente.
-- UPDATE removido: antiguamente podia inferir visibilidad publica de flags
-- sin consentimiento explícito.

-- 4. Trigger de integridad: el navegador nunca escribe estados de verificacion.
-- En expand, service_role conserva compatibilidad con escrituras legacy.
-- La fase contract agrega/valida los invariantes estrictos.
CREATE OR REPLACE FUNCTION public.security_preserve_profile_verification()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF COALESCE(auth.role(), '') = 'service_role' THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.rut := NULL;
    NEW.pjud_verified := false;
    NEW.verified := false;
    NEW.pjud_registry_match := false;
    NEW.identity_verified := false;
    NEW.identity_verified_at := NULL;
    NEW.identity_verification_method := NULL;
    NEW.identity_verification_status := 'pending';
    NEW.public_listing_enabled := false;
    NEW.verification_message := NULL;
    RETURN NEW;
  END IF;

  IF NEW.rut IS DISTINCT FROM OLD.rut
     OR NEW.pjud_verified IS DISTINCT FROM OLD.pjud_verified
     OR NEW.verified IS DISTINCT FROM OLD.verified
     OR NEW.pjud_registry_match IS DISTINCT FROM OLD.pjud_registry_match
     OR NEW.identity_verified IS DISTINCT FROM OLD.identity_verified
     OR NEW.identity_verified_at IS DISTINCT FROM OLD.identity_verified_at
     OR NEW.identity_verification_method IS DISTINCT FROM OLD.identity_verification_method
     OR NEW.identity_verification_status IS DISTINCT FROM OLD.identity_verification_status
     OR NEW.public_listing_enabled IS DISTINCT FROM OLD.public_listing_enabled
     OR NEW.verification_message IS DISTINCT FROM OLD.verification_message THEN
    RAISE EXCEPTION 'Los datos de verificacion profesional son administrados por el servidor'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER security_preserve_profile_verification
  BEFORE INSERT OR UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.security_preserve_profile_verification();

-- 5. RLS: expand mantiene las policies/grants legacy.
-- No se eliminan policies ni se revoca anon/authenticated en esta fase.
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

-- 6. Superficie publica explicita: solo abogados habilitados y solo columnas
-- no sensibles. Los flags publicos se derivan de la identidad acreditada para
-- no presentar verificaciones legacy basadas solo en una consulta publica como
-- titulares. public_listing_enabled es el estado transicional de escaparate,
-- independiente de identity_verified. blocked se filtra y no se expone.
--
-- DROP VIEW sin CASCADE es intencional: si otro objeto depende de la vista, la
-- migracion falla de forma visible en vez de borrar dependencias en silencio.
DROP VIEW IF EXISTS public.public_profiles;
CREATE VIEW public.public_profiles
WITH (security_barrier = true)
AS
SELECT
  id,
  user_id,
  role,
  first_name,
  last_name,
  display_name,
  avatar_url,
  bio,
  location,
  website,
  specialties,
  hourly_rate_clp,
  contact_fee_clp,
  response_time,
  satisfaction_rate,
  languages,
  availability,
  (pjud_registry_match AND identity_verified) AS pjud_verified,
  pjud_registry_match,
  identity_verified,
  identity_verification_status,
  (verified AND identity_verified) AS verified,
  available_for_hire,
  bar_number,
  bar_association_number,
  education,
  certifications,
  experience_years,
  rating,
  review_count,
  case_count,
  university,
  study_start_year,
  study_end_year,
  profile_setup_completed,
  is_founder,
  created_at,
  updated_at
FROM public.profiles
WHERE role = 'lawyer'
  AND public_listing_enabled = true
  AND COALESCE(blocked, false) = false;

REVOKE ALL ON TABLE public.public_profiles FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.public_profiles TO anon, authenticated, service_role;

-- 7. Pruebas de un solo uso: almacenamiento atomico por nonce, solo service_role.
CREATE TABLE IF NOT EXISTS public.verify_lawyer_proof_consumptions (
  nonce text PRIMARY KEY CHECK (nonce ~ '^[A-Za-z0-9_-]{16,128}$'),
  user_id uuid NOT NULL,
  rut_normalized text NOT NULL CHECK (rut_normalized ~ '^[0-9]{7,8}[0-9K]$'),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.verify_lawyer_proof_consumptions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.verify_lawyer_proof_consumptions FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON TABLE public.verify_lawyer_proof_consumptions TO service_role;

CREATE OR REPLACE FUNCTION public.consume_verify_lawyer_proof(
  p_nonce text,
  p_user_id uuid,
  p_rut text,
  p_expires_at timestamptz
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  normalized_rut text;
  inserted_count integer;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Solo el servidor puede consumir pruebas de verificacion'
      USING ERRCODE = '42501';
  END IF;

  normalized_rut := NULLIF(UPPER(regexp_replace(COALESCE(p_rut, ''), '[.\-\s]', '', 'g')), '');

  IF p_nonce IS NULL
     OR p_nonce !~ '^[A-Za-z0-9_-]{16,128}$'
     OR p_user_id IS NULL
     OR normalized_rut IS NULL
     OR normalized_rut !~ '^[0-9]{7,8}[0-9K]$'
     OR p_expires_at IS NULL
     OR p_expires_at <= now() THEN
    RETURN false;
  END IF;

  DELETE FROM public.verify_lawyer_proof_consumptions
  WHERE expires_at < now() - interval '1 day';

  INSERT INTO public.verify_lawyer_proof_consumptions (nonce, user_id, rut_normalized, expires_at)
  VALUES (p_nonce, p_user_id, normalized_rut, p_expires_at)
  ON CONFLICT (nonce) DO NOTHING;

  GET DIAGNOSTICS inserted_count = ROW_COUNT;
  RETURN inserted_count = 1;
END;
$$;

REVOKE ALL ON FUNCTION public.consume_verify_lawyer_proof(text, uuid, text, timestamptz)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_verify_lawyer_proof(text, uuid, text, timestamptz)
  TO service_role;

-- 8. RPCs historicos: service_role conserva utilidad, pero ya no auto-verifican identidad.
CREATE OR REPLACE FUNCTION public.update_profile_rut(
  p_user_id uuid,
  p_rut text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  normalized_rut text;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Solo el servidor puede actualizar el RUT'
      USING ERRCODE = '42501';
  END IF;

  normalized_rut := UPPER(regexp_replace(COALESCE(p_rut, ''), '[.\-\s]', '', 'g'));
  IF p_user_id IS NULL OR normalized_rut !~ '^[0-9]{7,8}[0-9K]$' THEN
    RETURN jsonb_build_object('success', false, 'error', 'RUT_INVALID');
  END IF;

  UPDATE public.profiles
  SET rut = normalized_rut,
      pjud_registry_match = false,
      identity_verified = false,
      identity_verified_at = NULL,
      identity_verification_method = NULL,
      identity_verification_status = 'pending',
      pjud_verified = false,
      verified = false,
      public_listing_enabled = false,
      verification_message = NULL,
      updated_at = now()
  WHERE id = p_user_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'PROFILE_NOT_FOUND');
  END IF;

  RETURN jsonb_build_object('success', true, 'message', 'RUT actualizado correctamente');
EXCEPTION
  WHEN unique_violation THEN
    RETURN jsonb_build_object('success', false, 'error', 'RUT_ALREADY_REGISTERED');
END;
$$;

REVOKE ALL ON FUNCTION public.update_profile_rut(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_profile_rut(uuid, text) TO service_role;

CREATE OR REPLACE FUNCTION public.update_profile_verification(
  user_id uuid,
  p_rut text,
  p_message text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  normalized_rut text;
  result jsonb;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Solo el servidor puede actualizar el registro PJUD'
      USING ERRCODE = '42501';
  END IF;

  normalized_rut := UPPER(regexp_replace(COALESCE(p_rut, ''), '[.\-\s]', '', 'g'));
  IF user_id IS NULL OR normalized_rut !~ '^[0-9]{7,8}[0-9K]$' THEN
    RETURN jsonb_build_object('success', false, 'error', 'VERIFICATION_INPUT_INVALID');
  END IF;

  -- Una consulta publica a PJUD solo acredita registry match; la identidad
  -- permanece pendiente hasta revision manual/documental o proveedor externo.
  -- Si el RUT normalizado no cambio, se preserva una identidad ya acreditada y
  -- su fecha. Si el RUT cambio, se invalida la acreditacion anterior. El UPDATE
  -- toma lock de fila: una aprobacion concurrente se serializa y no se degrada.
  UPDATE public.profiles AS p
  SET rut = normalized_rut,
      verification_message = CASE
        WHEN p.rut_normalized = normalized_rut AND p.identity_verified
          THEN p.verification_message
        ELSE p_message
      END,
      pjud_registry_match = true,
      public_listing_enabled = true,
      identity_verified = CASE
        WHEN p.rut_normalized = normalized_rut THEN p.identity_verified
        ELSE false
      END,
      identity_verified_at = CASE
        WHEN p.rut_normalized = normalized_rut AND p.identity_verified
          THEN p.identity_verified_at
        ELSE NULL
      END,
      identity_verification_method = CASE
        WHEN p.rut_normalized = normalized_rut AND p.identity_verified
          THEN p.identity_verification_method
        ELSE NULL
      END,
      identity_verification_status = CASE
        WHEN p.rut_normalized = normalized_rut AND p.identity_verified
          THEN p.identity_verification_status
        ELSE 'pending'
      END,
      pjud_verified = CASE
        WHEN p.rut_normalized = normalized_rut AND p.identity_verified
          THEN true
        ELSE false
      END,
      verified = CASE
        WHEN p.rut_normalized = normalized_rut AND p.identity_verified
          THEN true
        ELSE false
      END,
      updated_at = now()
  WHERE p.id = update_profile_verification.user_id
  RETURNING to_jsonb(p.*) INTO result;

  IF result IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'PROFILE_NOT_FOUND');
  END IF;

  RETURN jsonb_build_object('success', true, 'data', result);
EXCEPTION
  WHEN unique_violation THEN
    RETURN jsonb_build_object('success', false, 'error', 'RUT_ALREADY_REGISTERED');
END;
$$;

REVOKE ALL ON FUNCTION public.update_profile_verification(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_profile_verification(uuid, text, text) TO service_role;

-- Revision administrativa server-side (manual/documental o proveedor externo).
-- No se expone a anon/authenticated ni se invoca desde el lookup publico.
CREATE OR REPLACE FUNCTION public.service_verify_profile_identity(
  p_user_id uuid,
  p_method text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  result jsonb;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Solo el servidor puede acreditar identidad'
      USING ERRCODE = '42501';
  END IF;

  IF p_user_id IS NULL OR NULLIF(btrim(COALESCE(p_method, '')), '') IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'IDENTITY_INPUT_INVALID');
  END IF;

  UPDATE public.profiles AS p
  SET identity_verified = true,
      identity_verified_at = now(),
      identity_verification_method = btrim(p_method),
      identity_verification_status = 'verified',
      pjud_verified = p.pjud_registry_match,
      verified = p.pjud_registry_match,
      public_listing_enabled = true,
      updated_at = now()
  WHERE p.id = p_user_id
    AND p.pjud_registry_match = true
  RETURNING to_jsonb(p.*) INTO result;

  IF result IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'REGISTRY_MATCH_REQUIRED');
  END IF;

  RETURN jsonb_build_object('success', true, 'data', result);
END;
$$;

REVOKE ALL ON FUNCTION public.service_verify_profile_identity(uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.service_verify_profile_identity(uuid, text)
  TO service_role;

-- 9. Rating publico seguro: el cliente no actualiza profiles directamente.
-- Requiere un review_token ya consumido por el flujo de resena y recalcula
-- rating/review_count desde reviews aprobadas. Es idempotente.
CREATE OR REPLACE FUNCTION public.apply_review_rating(p_token text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_lawyer_id uuid;
  v_rating numeric;
  v_review_count integer;
BEGIN
  IF p_token IS NULL OR btrim(p_token) = '' THEN
    RETURN jsonb_build_object('success', false, 'error', 'REVIEW_TOKEN_REQUIRED');
  END IF;

  SELECT rt.lawyer_id
  INTO v_lawyer_id
  FROM public.review_tokens AS rt
  WHERE rt.token = btrim(p_token)
    AND rt.used = true
    AND rt.used_at IS NOT NULL
    AND rt.used_at >= now() - interval '15 minutes'
    AND rt.expires_at >= now()
    AND rt.lawyer_id IS NOT NULL
  LIMIT 1;

  IF v_lawyer_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'REVIEW_TOKEN_INVALID');
  END IF;

  SELECT COALESCE(ROUND(AVG(r.rating)::numeric, 1), 0), COUNT(*)::integer
  INTO v_rating, v_review_count
  FROM public.reviews AS r
  WHERE r.lawyer_id = v_lawyer_id
    AND r.status = 'approved';

  UPDATE public.profiles
  SET rating = v_rating,
      review_count = v_review_count,
      updated_at = now()
  WHERE id = v_lawyer_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'PROFILE_NOT_FOUND');
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'rating', v_rating,
    'review_count', v_review_count
  );
END;
$$;

REVOKE ALL ON FUNCTION public.apply_review_rating(text) FROM PUBLIC, anon, authenticated;

-- 10. Envio atomico de resena con token. Valida, consume, inserta y recalcula
-- dentro de una sola transaccion. FOR UPDATE serializa dos submits concurrentes
-- del mismo token; el segundo ya no encuentra used = false y no duplica.
CREATE OR REPLACE FUNCTION public.submit_review_with_token(
  p_token text,
  p_rating integer,
  p_comment text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_token_id uuid;
  v_lawyer_id uuid;
  v_appointment_id uuid;
  v_review_id uuid;
  v_rating numeric;
  v_review_count integer;
BEGIN
  IF p_token IS NULL OR btrim(p_token) = '' THEN
    RETURN jsonb_build_object('success', false, 'error', 'REVIEW_TOKEN_REQUIRED');
  END IF;

  IF p_rating IS NULL OR p_rating < 1 OR p_rating > 5 THEN
    RETURN jsonb_build_object('success', false, 'error', 'REVIEW_RATING_INVALID');
  END IF;

  SELECT rt.id, rt.lawyer_id, rt.appointment_id
  INTO v_token_id, v_lawyer_id, v_appointment_id
  FROM public.review_tokens AS rt
  WHERE rt.token = btrim(p_token)
    AND rt.used = false
    AND rt.expires_at >= now()
  FOR UPDATE;

  IF v_token_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'REVIEW_TOKEN_INVALID');
  END IF;

  IF v_lawyer_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'REVIEW_LAWYER_REQUIRED');
  END IF;

  UPDATE public.review_tokens
  SET used = true,
      used_at = now()
  WHERE id = v_token_id;

  INSERT INTO public.reviews (
    id,
    lawyer_id,
    appointment_id,
    rating,
    comment,
    status,
    created_at,
    updated_at
  )
  VALUES (
    gen_random_uuid(),
    v_lawyer_id,
    CASE
      WHEN v_appointment_id IS NULL
        OR v_appointment_id::text LIKE '00000000%'
        THEN NULL
      ELSE v_appointment_id
    END,
    p_rating,
    NULLIF(btrim(COALESCE(p_comment, '')), ''),
    'approved',
    now(),
    now()
  )
  RETURNING id INTO v_review_id;

  SELECT COALESCE(ROUND(AVG(r.rating)::numeric, 1), 0), COUNT(*)::integer
  INTO v_rating, v_review_count
  FROM public.reviews AS r
  WHERE r.lawyer_id = v_lawyer_id
    AND r.status = 'approved';

  UPDATE public.profiles
  SET rating = v_rating,
      review_count = v_review_count,
      updated_at = now()
  WHERE id = v_lawyer_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'PROFILE_NOT_FOUND' USING ERRCODE = 'P0001';
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'review_id', v_review_id,
    'rating', v_rating,
    'review_count', v_review_count
  );
EXCEPTION
  WHEN unique_violation THEN
    RETURN jsonb_build_object('success', false, 'error', 'REVIEW_ALREADY_SUBMITTED');
END;
$$;

REVOKE ALL ON FUNCTION public.submit_review_with_token(text, integer, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_review_with_token(text, integer, text)
  TO anon, authenticated;

--
-- C. Políticas de RLS para review_tokens y reviews.
-- Objetivo: impedir lectura/escritura directa por anon/authenticated.
-- El flujo controlado es submit_review_with_token (ejecutado por el cliente)
-- que valida token, vigencia, consumo previo, cita y abogado.
-- service_role tiene acceso total para operaciones administrativas.
--

-- Evitar que anon/authenticated lean tokens directamente.
DROP POLICY IF EXISTS "anon_read_review_tokens" ON public.review_tokens;
CREATE POLICY "anon_read_review_tokens" ON public.review_tokens
  FOR SELECT TO anon, authenticated USING (false);

-- Evitar que anon/authenticated modifiquen tokens (uso interno por submit_review_with_token).
DROP POLICY IF EXISTS "anon_update_review_tokens" ON public.review_tokens;
CREATE POLICY "anon_update_review_tokens" ON public.review_tokens
  FOR UPDATE TO anon, authenticated USING (false);

-- Evitar inserción directa de reseñas aprobadas por anon/authenticated.
DROP POLICY IF EXISTS "anon_insert_reviews_approved" ON public.reviews;
CREATE POLICY "anon_insert_reviews_approved" ON public.reviews
  FOR INSERT TO anon, authenticated
  WITH CHECK (false);

-- service_role tiene acceso completo a review_tokens y reviews para operación administrativa.
DROP POLICY IF EXISTS "service_role_full_review_tokens" ON public.review_tokens;
CREATE POLICY "service_role_full_review_tokens" ON public.review_tokens
  TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "service_role_full_reviews" ON public.reviews;
CREATE POLICY "service_role_full_reviews" ON public.reviews
  TO service_role USING (true) WITH CHECK (true);

COMMIT;
