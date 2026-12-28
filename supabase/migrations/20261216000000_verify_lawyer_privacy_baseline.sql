--

-- Migración de baseline de privacidad para verify-lawyer-hardening

--

-- Objetivo: cerrar la exposición de public.profiles a usuarios anónimos,

--           garantizar que solo la vista public_profiles muestre datos públicos,

--           y mantener acceso controlado para authenticated y service_role.

--



-- 1. Eliminar políticas de lectura global que permitían anon ver todos los perfiles

DROP POLICY IF EXISTS "Enable read access for all users" ON public.profiles;

DROP POLICY IF EXISTS "Public profiles are viewable by everyone" ON public.profiles;



-- 2. Revocar todos los privilegios de tabla sobre public.profiles a anon y authenticated.

--    service_role conserva acceso total por diseño (role de servicio).

REVOKE ALL ON TABLE public.profiles FROM PUBLIC, anon, authenticated;



-- 3. Conceder SELECT sobre la vista pública solo a anon y authenticated.

--    La vista public_profiles filtra por role='lawyer', public_listing_enabled=true

--    y bloqueado=false, exponiendo solo datos visibles públicamente.

GRANT SELECT ON TABLE public.public_profiles TO anon, authenticated;



-- 4. Asegurar que existe la política de actualización propia para authenticated.

--    Esta política permite al usuario actualizar su propio perfil usando la PK `id`.

--    El trigger security_preserve_profile_verificación bloquea escrituras en campos

--    sensibles (rating, blocked, verified, pjud_verified, identity_*, public_listing_enabled).

DROP POLICY IF EXISTS "allow update own profile" ON public.profiles;

CREATE POLICY "allow update own profile"

  ON public.profiles

  FOR UPDATE

  TO authenticated

  USING (auth.uid() = user_id)

  WITH CHECK (auth.uid() = user_id);



-- 5. Comentar la tabla para documentar el nuevo baseline

COMMENT ON TABLE public.profiles IS

  'Tabla de perfiles de abogados. Acceso directo a anon/authenticated revocado.

   Consulte la vista public_profiles para datos públicos.

   service_role mantiene acceso total.

   Las escrituras están protegidas por el trigger security_preserve_profile_verification.';



--

-- 6. RPC: update_my_profile – permite al usuario autenticado actualizar solo

--    campos permitidos de su propio perfil. Usa auth.uid() internamente.

--    Corrección: asignaciones explícitas por campo whitelistado; tipos JSON

--    (arrays, números, booleanos, strings, null) se preservan sin conversión

--    indiscriminada a texto. No se interpolan valores del usuario en SQL dinámico.

--    No permite modificar campos protegidos (rating, blocked, etc.).

--

CREATE OR REPLACE FUNCTION public.update_my_profile(p_fields jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS
$$
DECLARE
  v_user uuid := auth.uid();
  v_allowed constant text[] :=
    array['display_name','bio','phone','location','website',
          'specialties','languages','experience_years',
          'hourly_rate_clp','contact_fee_clp',
          'response_time','satisfaction_rate',
          'certifications','bar_association_number',
          'bar_number','education','university',
          'profile_setup_completed'];
  v_key text;
  v_value jsonb;
BEGIN
  IF v_user IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'USER_NOT_AUTHENTICATED');
  END IF;

  IF p_fields IS NULL OR jsonb_typeof(p_fields) <> 'object' THEN
    RETURN jsonb_build_object('success', false, 'error', 'INVALID_FIELDS');
  END IF;

  -- Validar que todas las claves estén en la whitelist usando jsonb_each
  FOREACH v_key, v_value IN jsonb_each(p_fields) LOOP
    IF NOT (v_key = ANY(v_allowed)) THEN
      RETURN jsonb_build_object('success', false, 'error', 'FIELD_NOT_ALLOWED', v_key);
    END IF;
  END LOOP;

  -- Si no hay claves de la whitelist presentes, devolver error
  IF NOT EXISTS (SELECT 1 FROM jsonb_each(p_fields) AS j(key, value) WHERE key = ANY(v_allowed)) THEN
    RETURN jsonb_build_object('success', false, 'error', 'NO_FIELDS');
  END IF;

  -- Actualización explícita por cada campo whitelistado preservando tipos JSON.
  -- Cada asignación respeta el tipo original del valor (arrays, números, 
  -- booleanos, strings y null se manejan según el tipo de columna).
  
  -- Campo 1: display_name (text)
  IF 'display_name' = ANY(SELECT key FROM jsonb_each(p_fields) AS j(key, value)) THEN
    IF p_fields->'display_name' IS NOT NULL THEN
      UPDATE public.profiles SET display_name = p_fields->'display_name'::text WHERE user_id = v_user;
    END IF;
  END IF;
  -- Campo 2: bio (text)
  IF 'bio' = ANY(SELECT key FROM jsonb_each(p_fields) AS j(key, value)) THEN
    IF p_fields->'bio' IS NOT NULL THEN
      UPDATE public.profiles SET bio = p_fields->'bio'::text WHERE user_id = v_user;
    END IF;
  END IF;
  -- Campo 3: phone (text)
  IF 'phone' = ANY(SELECT key FROM jsonb_each(p_fields) AS j(key, value)) THEN
    IF p_fields->'phone' IS NOT NULL THEN
      UPDATE public.profiles SET phone = p_fields->'phone'::text WHERE user_id = v_user;
    END IF;
  END IF;
  -- Campo 4: location (text)
  IF 'location' = ANY(SELECT key FROM jsonb_each(p_fields) AS j(key, value)) THEN
    IF p_fields->'location' IS NOT NULL THEN
      UPDATE public.profiles SET location = p_fields->'location'::text WHERE user_id = v_user;
    END IF;
  END IF;
  -- Campo 5: website (text)
  IF 'website' = ANY(SELECT key FROM jsonb_each(p_fields) AS j(key, value)) THEN
    IF p_fields->'website' IS NOT NULL THEN
      UPDATE public.profiles SET website = p_fields->'website'::text WHERE user_id = v_user;
    END IF;
  END IF;
  -- Campo 6: specialties (text o text[])
  IF 'specialties' = ANY(SELECT key FROM jsonb_each(p_fields) AS j(key, value)) THEN
    IF p_fields->'specialties' IS NOT NULL THEN
      UPDATE public.profiles SET specialties = p_fields->'specialties' WHERE user_id = v_user;
    END IF;
  END IF;
  -- Campo 7: experience_years (numeric)
  IF 'experience_years' = ANY(SELECT key FROM jsonb_each(p_fields) AS j(key, value)) THEN
    IF p_fields->'experience_years' IS NOT NULL THEN
      UPDATE public.profiles SET experience_years = p_fields->'experience_years'::numeric WHERE user_id = v_user;
    END IF;
  END IF;
  -- Campo 8: hourly_rate_clp (numeric)
  IF 'hourly_rate_clp' = ANY(SELECT key FROM jsonb_each(p_fields) AS j(key, value)) THEN
    IF p_fields->'hourly_rate_clp' IS NOT NULL THEN
      UPDATE public.profiles SET hourly_rate_clp = p_fields->'hourly_rate_clp'::numeric WHERE user_id = v_user;
    END IF;
  END IF;
  -- Campo 9: contact_fee_clp (numeric)
  IF 'contact_fee_clp' = ANY(SELECT key FROM jsonb_each(p_fields) AS j(key, value)) THEN
    IF p_fields->'contact_fee_clp' IS NOT NULL THEN
      UPDATE public.profiles SET contact_fee_clp = p_fields->'contact_fee_clp'::numeric WHERE user_id = v_user;
    END IF;
  END IF;
  -- Campo 10: response_time (text)
  IF 'response_time' = ANY(SELECT key FROM jsonb_each(p_fields) AS j(key, value)) THEN
    IF p_fields->'response_time' IS NOT NULL THEN
      UPDATE public.profiles SET response_time = p_fields->'response_time'::text WHERE user_id = v_user;
    END IF;
  END IF;
  -- Campo 11: satisfaction_rate (numeric)
  IF 'satisfaction_rate' = ANY(SELECT key FROM jsonb_each(p_fields) AS j(key, value)) THEN
    IF p_fields->'satisfaction_rate' IS NOT NULL THEN
      UPDATE public.profiles SET satisfaction_rate = p_fields->'satisfaction_rate'::numeric WHERE user_id = v_user;
    END IF;
  END IF;
  -- Campo 12: certifications (text o jsonb)
  IF 'certifications' = ANY(SELECT key FROM jsonb_each(p_fields) AS j(key, value)) THEN
    IF p_fields->'certifications' IS NOT NULL THEN
      UPDATE public.profiles SET certifications = p_fields->'certifications' WHERE user_id = v_user;
    END IF;
  END IF;
  -- Campo 13: bar_association_number (text)
  IF 'bar_association_number' = ANY(SELECT key FROM jsonb_each(p_fields) AS j(key, value)) THEN
    IF p_fields->'bar_association_number' IS NOT NULL THEN
      UPDATE public.profiles SET bar_association_number = p_fields->'bar_association_number'::text WHERE user_id = v_user;
    END IF;
  END IF;
  -- Campo 14: bar_number (text)
  IF 'bar_number' = ANY(SELECT key FROM jsonb_each(p_fields) AS j(key, value)) THEN
    IF p_fields->'bar_number' IS NOT NULL THEN
      UPDATE public.profiles SET bar_number = p_fields->'bar_number'::text WHERE user_id = v_user;
    END IF;
  END IF;
  -- Campo 15: education (text o jsonb)
  IF 'education' = ANY(SELECT key FROM jsonb_each(p_fields) AS j(key, value)) THEN
    IF p_fields->'education' IS NOT NULL THEN
      UPDATE public.profiles SET education = p_fields->'education' WHERE user_id = v_user;
    END IF;
  END IF;
  -- Campo 16: university (text)
  IF 'university' = ANY(SELECT key FROM jsonb_each(p_fields) AS j(key, value)) THEN
    IF p_fields->'university' IS NOT NULL THEN
      UPDATE public.profiles SET university = p_fields->'university'::text WHERE user_id = v_user;
    END IF;
  END IF;
  -- Campo 17: profile_setup_completed (boolean)
  IF 'profile_setup_completed' = ANY(SELECT key FROM jsonb_each(p_fields) AS j(key, value)) THEN
    IF p_fields->'profile_setup_completed' IS NOT NULL THEN
      UPDATE public.profiles SET profile_setup_completed = p_fields->'profile_setup_completed'::boolean WHERE user_id = v_user;
    END IF;
  END IF;
  -- Campo 18: is_founder (boolean)
  IF 'is_founder' = ANY(SELECT key FROM jsonb_each(p_fields) AS j(key, value)) THEN
    IF p_fields->'is_founder' IS NOT NULL THEN
      UPDATE public.profiles SET is_founder = p_fields->'is_founder'::boolean WHERE user_id = v_user;
    END IF;
  END IF;

  RETURN jsonb_build_object('success', true, 'message', 'Perfil actualizado');
EXCEPTION
  WHEN others THEN
    -- Nunca exponer SQLERRM al cliente
    RETURN jsonb_build_object('success', false, 'error', 'INTERNAL_ERROR');
END;
$$;
--    ProfilePage realmente necesita. No incluye credenciales ni tokens.

--    (Mantiene la versión anterior; sin cambios en esta corrección.)

--

CREATE OR REPLACE FUNCTION public.get_my_private_profile()

RETURNS jsonb

LANGUAGE plpgsql

SECURITY DEFINER

SET search_path = public

AS $$

DECLARE

  v_user uuid := auth.uid();

BEGIN

  IF v_user IS NULL THEN

    RETURN jsonb_build_object('success', false, 'error', 'USER_NOT_AUTHENTICATED');

  END IF;



  RETURN jsonb_build_object(

    'success', true,

    'data', jsonb_build_object(

      'display_name', (SELECT display_name FROM public.profiles WHERE user_id = v_user),

      'bio',        (SELECT bio FROM public.profiles WHERE user_id = v_user),

      'phone',      (SELECT phone FROM public.profiles WHERE user_id = v_user),

      'location',   (SELECT location FROM public.profiles WHERE user_id = v_user),

      'website',    (SELECT website FROM public.profiles WHERE user_id = v_user),

      'specialties',(SELECT specialties FROM public.profiles WHERE user_id = v_user),
      'education',  (SELECT education FROM public.profiles WHERE user_id = v_user),
      'university', (SELECT university FROM public.profiles WHERE user_id = v_user),
      'study_start_year', (SELECT study_start_year FROM public.profiles WHERE user_id = v_user),
      'study_end_year',   (SELECT study_end_year FROM public.profiles WHERE user_id = v_user),
      'identity_verified', (SELECT identity_verified FROM public.profiles WHERE user_id = v_user),
      'identity_verification_status', (SELECT identity_verification_status FROM public.profiles WHERE user_id = v_user),
      'pjud_registry_match', (SELECT pjud_registry_match FROM public.profiles WHERE user_id = v_user)

    )

  );

END;

$$;



--

-- 8. Ajustar permisos de las nuevas RPC

-- Revocar ejecución a PUBLIC y anon

--

REVOKE ALL ON FUNCTION public.update_my_profile(jsonb) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.update_my_profile(jsonb) TO authenticated;



REVOKE ALL ON FUNCTION public.get_my_private_profile() FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.get_my_private_profile() TO authenticated;



--

-- 9. Ajustar permisos de apply_review_rating: quitar grant a authenticated

--    (submit_review_with_token ya recalcula rating de forma atómica;

--    esta RPC ya no se concede a ningún rol frontend).

--

REVOKE ALL ON FUNCTION public.apply_review_rating(text) FROM PUBLIC, anon, authenticated;



--

-- 10. Comentario final

COMMENT ON FUNCTION public.update_my_profile(jsonb) IS

  'RPC que permite al usuario autenticado actualizar solo los campos permitidos de su propio perfil.';

COMMENT ON FUNCTION public.get_my_private_profile() IS

  'RPC que devuelve solo los campos privados necesarios para el perfil del usuario autenticado.';


-- 11. Garantía de unicidad por usuario.
-- Cada usuario autenticado debe tener como máximo un perfil.
-- Este índice único asegura que auth.uid() = user_id sea efectivo a nivel de base de datos.
-- Si existieran duplicados, la migración fallaría y el administrador tendría
-- que reconciliar los perfiles antes de aplicarla.
CREATE UNIQUE INDEX IF NOT EXISTS profiles_user_id_key
  ON public.profiles (user_id);

--
-- Fin de la migración de baseline de privacidad

--

--