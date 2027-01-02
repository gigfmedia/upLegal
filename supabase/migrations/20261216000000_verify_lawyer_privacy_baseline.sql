-- Migracion de baseline de privacidad para verify-lawyer-hardening.
--
-- Objetivo: cerrar la exposicion de public.profiles a usuarios anonimos,
-- garantizar que solo la vista public_profiles muestre datos publicos y
-- mantener acceso controlado para authenticated y service_role.
--
-- Las escrituras sensibles de profiles se realizan por RPC SECURITY DEFINER o
-- desde service_role; el navegador conserva solo CRUD de su propia fila bajo RLS.

BEGIN;

-- 1. public.profiles: solo acceso autenticado a la fila propia o admin.
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.profiles FROM PUBLIC, anon, authenticated;
-- authenticated can only read the non‑sensitive columns (Mercado Pago tokens excluded).
-- email/blocked son de solo lectura para que las vistas admin bajo RLS
-- (propia fila o security_platform_admin()) sigan funcionando.
GRANT SELECT (id, user_id, email, blocked, role, first_name, last_name, display_name, avatar_url, bio, phone, location, website, specialties, hourly_rate_clp, contact_fee_clp, response_time, satisfaction_rate, languages, availability, available_for_hire, verified, pjud_verified, pjud_registry_match, identity_verified, identity_verified_at, identity_verification_method, identity_verification_status, public_listing_enabled, bar_number, bar_association_number, education, certifications, experience_years, rating, review_count, case_count, university, study_start_year, study_end_year, profile_setup_completed, is_founder, meet_link, has_used_free_consultation, rut, verification_message, terms_accepted_at, terms_version, privacy_acknowledged_at, privacy_version, created_at, updated_at) ON public.profiles TO authenticated;
-- authenticated may UPDATE his own row, but only on the same non‑sensitive columns; INSERT and DELETE are disallowed (handled by RLS policies)
GRANT UPDATE (id, user_id, role, first_name, last_name, display_name, avatar_url, bio, phone, location, website, specialties, hourly_rate_clp, contact_fee_clp, response_time, satisfaction_rate, languages, availability, available_for_hire, verified, pjud_verified, pjud_registry_match, identity_verified, identity_verified_at, identity_verification_method, identity_verification_status, public_listing_enabled, bar_number, bar_association_number, education, certifications, experience_years, rating, review_count, case_count, university, study_start_year, study_end_year, profile_setup_completed, is_founder, meet_link, has_used_free_consultation, rut, verification_message, terms_accepted_at, terms_version, privacy_acknowledged_at, privacy_version, created_at, updated_at) ON public.profiles TO authenticated;
GRANT ALL ON TABLE public.profiles TO service_role;

DO $$
DECLARE
  v_policy record;
BEGIN
  FOR v_policy IN
    SELECT policyname
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'profiles'
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.profiles', v_policy.policyname);
  END LOOP;
END $$;

CREATE POLICY profiles_select_own_or_admin
  ON public.profiles
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id OR public.security_platform_admin());

CREATE POLICY profiles_insert_own
  ON public.profiles
  FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY profiles_update_own_or_admin
  ON public.profiles
  FOR UPDATE
  TO authenticated
  USING (auth.uid() = user_id OR public.security_platform_admin())
  WITH CHECK (auth.uid() = user_id OR public.security_platform_admin());

CREATE POLICY profiles_delete_own_or_admin
  ON public.profiles
  FOR DELETE
  TO authenticated
  USING (auth.uid() = user_id OR public.security_platform_admin());

COMMENT ON TABLE public.profiles IS
  'Tabla de perfiles. anon no tiene acceso. authenticated solo puede leer y operar su propia fila (user_id = auth.uid()), salvo admin de plataforma. Los campos sensibles de verificacion, rating, conteos y bloqueo se protegen con triggers/RPC. service_role conserva acceso total.';

-- 2. Superficie publica: la vista es de solo lectura. M1900 define/actualiza
--    el contrato 25/38 columnas; aqui solo se ajustan privilegios si ya existe.
DO $$
BEGIN
  IF to_regclass('public.public_profiles') IS NOT NULL THEN
    EXECUTE 'REVOKE ALL ON TABLE public.public_profiles FROM PUBLIC, anon, authenticated';
    EXECUTE 'GRANT SELECT ON TABLE public.public_profiles TO anon, authenticated';
  END IF;
END $$;

-- 3. Resenas y tokens: lectura publica solo de resenas aprobadas, escritura de
--    resenas via submit_review_with_token, tokens solo via RPC/service_role.
ALTER TABLE public.reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.review_tokens ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.reviews FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.reviews TO anon, authenticated;
GRANT UPDATE ON TABLE public.reviews TO authenticated;
GRANT ALL ON TABLE public.reviews TO service_role;

REVOKE ALL ON TABLE public.review_tokens FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.review_tokens TO service_role;

DO $$
DECLARE
  v_policy record;
BEGIN
  FOR v_policy IN
    SELECT tablename, policyname
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename IN ('reviews', 'review_tokens')
  LOOP
    EXECUTE format(
      'DROP POLICY IF EXISTS %I ON public.%I',
      v_policy.policyname,
      v_policy.tablename
    );
  END LOOP;
END $$;

CREATE POLICY reviews_select_approved_or_admin
  ON public.reviews
  FOR SELECT
  TO anon, authenticated
  USING (status = 'approved' OR public.security_platform_admin());

CREATE POLICY reviews_update_admin
  ON public.reviews
  FOR UPDATE
  TO authenticated
  USING (public.security_platform_admin())
  WITH CHECK (public.security_platform_admin());

CREATE POLICY review_tokens_deny_clients
  ON public.review_tokens
  FOR ALL
  TO anon, authenticated
  USING (false)
  WITH CHECK (false);

-- 4. RPC de perfil propio: lectura limitada al propietario.
CREATE OR REPLACE FUNCTION public.get_my_private_profile()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_data jsonb;
BEGIN
  IF v_user IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'USER_NOT_AUTHENTICATED');
  END IF;

  SELECT jsonb_build_object(
    'id', p.id,
    'user_id', p.user_id,
    'role', p.role,
    'first_name', p.first_name,
    'last_name', p.last_name,
    'display_name', p.display_name,
    'avatar_url', p.avatar_url,
    'bio', p.bio,
    'phone', p.phone,
    'location', p.location,
    'website', p.website,
    'specialties', p.specialties,
    'hourly_rate_clp', p.hourly_rate_clp,
    'contact_fee_clp', p.contact_fee_clp,
    'response_time', p.response_time,
    'satisfaction_rate', p.satisfaction_rate,
    'languages', p.languages,
    'availability', p.availability,
    'available_for_hire', p.available_for_hire,
    'verified', p.verified,
    'pjud_verified', p.pjud_verified,
    'pjud_registry_match', p.pjud_registry_match,
    'identity_verified', p.identity_verified,
    'identity_verified_at', p.identity_verified_at,
    'identity_verification_method', p.identity_verification_method,
    'identity_verification_status', p.identity_verification_status,
    'public_listing_enabled', p.public_listing_enabled,
    'bar_number', p.bar_number,
    'bar_association_number', p.bar_association_number,
    'education', p.education,
    'certifications', p.certifications,
    'experience_years', p.experience_years,
    'rating', p.rating,
    'review_count', p.review_count,
    'case_count', p.case_count,
    'university', p.university,
    'study_start_year', p.study_start_year,
    'study_end_year', p.study_end_year,
    'profile_setup_completed', p.profile_setup_completed,
    'is_founder', p.is_founder,
    'meet_link', p.meet_link,
    'has_used_free_consultation', p.has_used_free_consultation,
    'rut', p.rut,
    'verification_message', p.verification_message,
    'terms_accepted_at', p.terms_accepted_at,
    'terms_version', p.terms_version,
    'privacy_acknowledged_at', p.privacy_acknowledged_at,
    'privacy_version', p.privacy_version,
    'created_at', p.created_at,
    'updated_at', p.updated_at
  )
  INTO v_data
  FROM public.profiles AS p
  WHERE p.user_id = v_user
  LIMIT 1;

  RETURN jsonb_build_object(
    'success', true,
    'data', COALESCE(v_data, 'null'::jsonb)
  );
END;
$$;

-- 5. RPC de actualizacion propia: whitelist explicita, ownership por user_id,
--    sin campos de verificacion/rating/role/publicacion.
CREATE OR REPLACE FUNCTION public.update_my_profile(p_fields jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_allowed CONSTANT text[] := ARRAY[
    'first_name', 'last_name', 'display_name', 'bio', 'phone', 'location',
    'website', 'avatar_url', 'meet_link', 'availability', 'response_time',
    'specialties', 'languages', 'experience_years', 'hourly_rate_clp',
    'contact_fee_clp', 'satisfaction_rate', 'certifications',
    'bar_association_number', 'bar_number', 'education', 'university',
    'study_start_year', 'study_end_year', 'profile_setup_completed',
    'available_for_hire'
  ];
  v_key text;
  v_value jsonb;
  v_updated boolean := false;
BEGIN
  IF v_user IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'USER_NOT_AUTHENTICATED');
  END IF;

  IF p_fields IS NULL OR jsonb_typeof(p_fields) <> 'object' THEN
    RETURN jsonb_build_object('success', false, 'error', 'INVALID_FIELDS');
  END IF;

  -- Validate that p_fields contains only allowed keys; any disallowed key causes an early error.
  IF EXISTS(SELECT FROM jsonb_object_keys(p_fields) AS k(key) WHERE NOT k.key = ANY(v_allowed)) THEN
    RETURN jsonb_build_object('success', false, 'error', 'FIELD_NOT_ALLOWED');
  END IF;

  IF p_fields = '{}'::jsonb THEN
    RETURN jsonb_build_object('success', false, 'error', 'NO_FIELDS');
  END IF;

  -- Validate types before any UPDATE: a normal RETURN does not roll back
  -- writes already executed in this function.
  IF p_fields ? 'specialties'
     AND COALESCE(jsonb_typeof(p_fields->'specialties'), 'null') NOT IN ('array', 'string', 'null') THEN
    RETURN jsonb_build_object('success', false, 'error', 'INVALID_FIELD_VALUE', 'field', 'specialties');
  END IF;
  IF p_fields ? 'languages'
     AND COALESCE(jsonb_typeof(p_fields->'languages'), 'null') NOT IN ('array', 'string', 'null') THEN
    RETURN jsonb_build_object('success', false, 'error', 'INVALID_FIELD_VALUE', 'field', 'languages');
  END IF;

  IF p_fields ? 'first_name' THEN
    UPDATE public.profiles SET first_name = p_fields->>'first_name', updated_at = now() WHERE user_id = v_user;
    v_updated := FOUND OR v_updated;
  END IF;
  IF p_fields ? 'last_name' THEN
    UPDATE public.profiles SET last_name = p_fields->>'last_name', updated_at = now() WHERE user_id = v_user;
    v_updated := FOUND OR v_updated;
  END IF;
  IF p_fields ? 'display_name' THEN
    UPDATE public.profiles SET display_name = p_fields->>'display_name', updated_at = now() WHERE user_id = v_user;
    v_updated := FOUND OR v_updated;
  END IF;
  IF p_fields ? 'bio' THEN
    UPDATE public.profiles SET bio = p_fields->>'bio', updated_at = now() WHERE user_id = v_user;
    v_updated := FOUND OR v_updated;
  END IF;
  IF p_fields ? 'phone' THEN
    UPDATE public.profiles SET phone = p_fields->>'phone', updated_at = now() WHERE user_id = v_user;
    v_updated := FOUND OR v_updated;
  END IF;
  IF p_fields ? 'location' THEN
    UPDATE public.profiles SET location = p_fields->>'location', updated_at = now() WHERE user_id = v_user;
    v_updated := FOUND OR v_updated;
  END IF;
  IF p_fields ? 'website' THEN
    UPDATE public.profiles SET website = p_fields->>'website', updated_at = now() WHERE user_id = v_user;
    v_updated := FOUND OR v_updated;
  END IF;
  IF p_fields ? 'avatar_url' THEN
    UPDATE public.profiles SET avatar_url = p_fields->>'avatar_url', updated_at = now() WHERE user_id = v_user;
    v_updated := FOUND OR v_updated;
  END IF;
  IF p_fields ? 'meet_link' THEN
    UPDATE public.profiles SET meet_link = p_fields->>'meet_link', updated_at = now() WHERE user_id = v_user;
    v_updated := FOUND OR v_updated;
  END IF;
  IF p_fields ? 'availability' THEN
    UPDATE public.profiles SET availability = p_fields->>'availability', updated_at = now() WHERE user_id = v_user;
    v_updated := FOUND OR v_updated;
  END IF;
  IF p_fields ? 'response_time' THEN
    UPDATE public.profiles SET response_time = p_fields->>'response_time', updated_at = now() WHERE user_id = v_user;
    v_updated := FOUND OR v_updated;
  END IF;
  IF p_fields ? 'bar_association_number' THEN
    UPDATE public.profiles SET bar_association_number = p_fields->>'bar_association_number', updated_at = now() WHERE user_id = v_user;
    v_updated := FOUND OR v_updated;
  END IF;
  IF p_fields ? 'bar_number' THEN
    UPDATE public.profiles SET bar_number = p_fields->>'bar_number', updated_at = now() WHERE user_id = v_user;
    v_updated := FOUND OR v_updated;
  END IF;
  IF p_fields ? 'university' THEN
    UPDATE public.profiles SET university = p_fields->>'university', updated_at = now() WHERE user_id = v_user;
    v_updated := FOUND OR v_updated;
  END IF;

  IF p_fields ? 'specialties' THEN
    IF p_fields->'specialties' IS NULL OR jsonb_typeof(p_fields->'specialties') = 'null' THEN
      UPDATE public.profiles SET specialties = NULL, updated_at = now() WHERE user_id = v_user;
    ELSIF jsonb_typeof(p_fields->'specialties') = 'array' THEN
      UPDATE public.profiles
      SET specialties = ARRAY(SELECT jsonb_array_elements_text(p_fields->'specialties')),
          updated_at = now()
      WHERE user_id = v_user;
    ELSIF jsonb_typeof(p_fields->'specialties') = 'string' THEN
      UPDATE public.profiles
      SET specialties = ARRAY[p_fields->>'specialties'],
          updated_at = now()
      WHERE user_id = v_user;
    ELSE
      RETURN jsonb_build_object('success', false, 'error', 'INVALID_FIELD_VALUE', 'field', 'specialties');
    END IF;
    v_updated := FOUND OR v_updated;
  END IF;

  IF p_fields ? 'languages' THEN
    IF p_fields->'languages' IS NULL OR jsonb_typeof(p_fields->'languages') = 'null' THEN
      UPDATE public.profiles SET languages = NULL, updated_at = now() WHERE user_id = v_user;
    ELSIF jsonb_typeof(p_fields->'languages') = 'array' THEN
      UPDATE public.profiles
      SET languages = ARRAY(SELECT jsonb_array_elements_text(p_fields->'languages')),
          updated_at = now()
      WHERE user_id = v_user;
    ELSIF jsonb_typeof(p_fields->'languages') = 'string' THEN
      UPDATE public.profiles
      SET languages = ARRAY[p_fields->>'languages'],
          updated_at = now()
      WHERE user_id = v_user;
    ELSE
      RETURN jsonb_build_object('success', false, 'error', 'INVALID_FIELD_VALUE', 'field', 'languages');
    END IF;
    v_updated := FOUND OR v_updated;
  END IF;

  IF p_fields ? 'education' THEN
    UPDATE public.profiles
    SET education = CASE
          WHEN p_fields->'education' IS NULL OR jsonb_typeof(p_fields->'education') = 'null'
            THEN NULL
          ELSE p_fields->'education'
        END,
        updated_at = now()
    WHERE user_id = v_user;
    v_updated := FOUND OR v_updated;
  END IF;
  IF p_fields ? 'certifications' THEN
    UPDATE public.profiles
    SET certifications = CASE
          WHEN p_fields->'certifications' IS NULL OR jsonb_typeof(p_fields->'certifications') = 'null'
            THEN NULL
          ELSE p_fields->'certifications'
        END,
        updated_at = now()
    WHERE user_id = v_user;
    v_updated := FOUND OR v_updated;
  END IF;

  IF p_fields ? 'experience_years' THEN
    UPDATE public.profiles
    SET experience_years = NULLIF(btrim(p_fields->>'experience_years'), '')::integer,
        updated_at = now()
    WHERE user_id = v_user;
    v_updated := FOUND OR v_updated;
  END IF;
  IF p_fields ? 'hourly_rate_clp' THEN
    UPDATE public.profiles
    SET hourly_rate_clp = NULLIF(btrim(p_fields->>'hourly_rate_clp'), '')::integer,
        updated_at = now()
    WHERE user_id = v_user;
    v_updated := FOUND OR v_updated;
  END IF;
  IF p_fields ? 'contact_fee_clp' THEN
    UPDATE public.profiles
    SET contact_fee_clp = NULLIF(btrim(p_fields->>'contact_fee_clp'), '')::integer,
        updated_at = now()
    WHERE user_id = v_user;
    v_updated := FOUND OR v_updated;
  END IF;
  IF p_fields ? 'satisfaction_rate' THEN
    UPDATE public.profiles
    SET satisfaction_rate = NULLIF(btrim(p_fields->>'satisfaction_rate'), '')::integer,
        updated_at = now()
    WHERE user_id = v_user;
    v_updated := FOUND OR v_updated;
  END IF;
  IF p_fields ? 'study_start_year' THEN
    UPDATE public.profiles
    SET study_start_year = NULLIF(btrim(p_fields->>'study_start_year'), '')::integer,
        updated_at = now()
    WHERE user_id = v_user;
    v_updated := FOUND OR v_updated;
  END IF;
  IF p_fields ? 'study_end_year' THEN
    UPDATE public.profiles
    SET study_end_year = NULLIF(btrim(p_fields->>'study_end_year'), '')::integer,
        updated_at = now()
    WHERE user_id = v_user;
    v_updated := FOUND OR v_updated;
  END IF;

  IF p_fields ? 'profile_setup_completed' THEN
    UPDATE public.profiles
    SET profile_setup_completed = (p_fields->>'profile_setup_completed')::boolean,
        updated_at = now()
    WHERE user_id = v_user;
    v_updated := FOUND OR v_updated;
  END IF;
  IF p_fields ? 'available_for_hire' THEN
    UPDATE public.profiles
    SET available_for_hire = (p_fields->>'available_for_hire')::boolean,
        updated_at = now()
    WHERE user_id = v_user;
    v_updated := FOUND OR v_updated;
  END IF;

  IF NOT v_updated THEN
    RETURN jsonb_build_object('success', false, 'error', 'PROFILE_NOT_FOUND');
  END IF;

  RETURN jsonb_build_object('success', true, 'message', 'Perfil actualizado');
EXCEPTION
  WHEN invalid_text_representation OR numeric_value_out_of_range OR check_violation THEN
    RETURN jsonb_build_object('success', false, 'error', 'INVALID_FIELD_VALUE');
  WHEN unique_violation THEN
    RETURN jsonb_build_object('success', false, 'error', 'PROFILE_CONFLICT');
  WHEN others THEN
    RETURN jsonb_build_object('success', false, 'error', 'INTERNAL_ERROR');
END;
$$;

-- 5b. Envio atomico de resena con token + serializacion por abogado.
--     Bloquea la fila del abogado con FOR NO KEY UPDATE antes de recalcular
--     el agregado para que dos resenas concurrentes del mismo abogado no
--     guarden un review_count/rating obsoleto. No usar FOR UPDATE: el INSERT
--     en reviews ya toma FOR KEY SHARE por la FK y podria deadlockear.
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

  IF v_appointment_id IS NULL OR v_appointment_id::text LIKE '00000000%' THEN
    RETURN jsonb_build_object('success', false, 'error', 'REVIEW_APPOINTMENT_REQUIRED');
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
    v_appointment_id,
    p_rating,
    NULLIF(btrim(COALESCE(p_comment, '')), ''),
    'approved',
    now(),
    now()
  )
  RETURNING id INTO v_review_id;

  PERFORM 1
  FROM public.profiles AS p
  WHERE p.id = v_lawyer_id
  FOR NO KEY UPDATE;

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

-- 6. Permisos de RPC. Las operaciones sensibles quedan solo para service_role o
--    para las RPC que derivan el propietario desde auth.uid().
REVOKE ALL ON FUNCTION public.update_my_profile(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_my_profile(jsonb) TO authenticated;

REVOKE ALL ON FUNCTION public.get_my_private_profile() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_private_profile() TO authenticated;

REVOKE ALL ON FUNCTION public.apply_review_rating(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_review_rating(text) TO service_role;

REVOKE ALL ON FUNCTION public.submit_review_with_token(text, integer, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_review_with_token(text, integer, text)
  TO anon, authenticated;

REVOKE ALL ON FUNCTION public.get_review_token_context(text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_review_token_context(text)
  TO anon, authenticated;

REVOKE ALL ON FUNCTION public.calculate_lawyer_rating(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.calculate_lawyer_rating(uuid) TO service_role;

REVOKE ALL ON FUNCTION public.increment_review_count(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.increment_review_count(uuid) TO service_role;

COMMENT ON FUNCTION public.update_my_profile(jsonb) IS
  'RPC que permite al usuario autenticado actualizar solo los campos no sensibles de su propio perfil, por user_id = auth.uid().';
COMMENT ON FUNCTION public.get_my_private_profile() IS
  'RPC que devuelve solo los campos privados necesarios para el perfil del usuario autenticado, por user_id = auth.uid().';

-- RPC administrativa para bloquear/desbloquear usuarios (solo service_role)
CREATE OR REPLACE FUNCTION public.admin_toggle_block_user(p_user_id uuid, p_blocked boolean)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF COALESCE(auth.role(), '') IS DISTINCT FROM 'service_role'
     AND NOT public.security_platform_admin() THEN
    RETURN jsonb_build_object('success', false, 'error', 'FORBIDDEN');
  END IF;

  IF p_user_id IS NULL OR p_blocked IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'INVALID_FIELDS');
  END IF;

  UPDATE public.profiles
  SET blocked = p_blocked,
      updated_at = now()
  WHERE id = p_user_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'NOT_FOUND');
  END IF;

  RETURN jsonb_build_object('success', true, 'id', p_user_id, 'blocked', p_blocked);
EXCEPTION
  WHEN others THEN
    RETURN jsonb_build_object('success', false, 'error', SQLERRM);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_toggle_block_user(uuid, boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_toggle_block_user(uuid, boolean) TO service_role;

COMMENT ON FUNCTION public.admin_toggle_block_user(uuid, boolean) IS
  'RPC administrativa para establecer el campo blocked de un perfil. Ejecutable solo por service_role.';

COMMIT;
