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
  USING (auth.uid() = id)
  WITH CHECK (auth.uid() = id);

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
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_allowed constant text[] :=
    array['display_name','bio','phone','location','website',
          'specialties','languages','experience_years',
          'hourly_rate_clp','contact_fee_clp',
          'response_time','satisfaction_rate',
          'certifications','bar_association_number',
          'bar_number','education','university',
          'profile_setup_completed','is_founder'];
  v_key text;
BEGIN
  IF v_user IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'USER_NOT_AUTHENTICATED');
  END IF;

  IF p_fields IS NULL OR jsonb_typeof(p_fields) <> 'object' THEN
    RETURN jsonb_build_object('success', false, 'error', 'INVALID_FIELDS');
  END IF;

  -- Validar que todas las claves estén en la whitelist
  FOREACH v_key IN SELECT jsonb_object_keys(p_fields) LOOP
    IF NOT (v_key = ANY(v_allowed)) THEN
      RETURN jsonb_build_object('success', false, 'error', 'FIELD_NOT_ALLOWED', v_key);
    END IF;
  END LOOP;

  -- Si no hay claves de la whitelist presentes, devolver error
  IF NOT EXISTS (SELECT 1 FROM jsonb_each(p_fields) AS j(key) WHERE v_key = ANY(v_allowed)) THEN
    RETURN jsonb_build_object('success', false, 'error', 'NO_FIELDS');
  END IF;

  -- Actualización explícita por cada campo whitelistado.
  -- Cada asignación preserva el tipo JSON original del valor suministrado.
  IF v_allowed[1] = ANY(SELECT jsonb_object_keys(p_fields)) THEN
    IF p_fields->>v_allowed[1] IS NOT NULL OR p_fields->v_allowed[1] IS NOT NULL THEN
      UPDATE public.profiles SET display_name = p_fields->>v_allowed[1] WHERE id = v_user;
    END IF;
  END IF;
  IF v_allowed[2] = ANY(SELECT jsonb_object_keys(p_fields)) THEN
    IF p_fields->>v_allowed[2] IS NOT NULL OR p_fields->v_allowed[2] IS NOT NULL THEN
      UPDATE public.profiles SET bio = p_fields->>v_allowed[2] WHERE id = v_user;
    END IF;
  END IF;
  IF v_allowed[3] = ANY(SELECT jsonb_object_keys(p_fields)) THEN
    IF p_fields->>v_allowed[3] IS NOT NULL OR p_fields->v_allowed[3] IS NOT NULL THEN
      UPDATE public.profiles SET phone = p_fields->>v_allowed[3] WHERE id = v_user;
    END IF;
  END IF;
  IF v_allowed[4] = ANY(SELECT jsonb_object_keys(p_fields)) THEN
    IF p_fields->>v_allowed[4] IS NOT NULL OR p_fields->v_allowed[4] IS NOT NULL THEN
      UPDATE public.profiles SET location = p_fields->>v_allowed[4] WHERE id = v_user;
    END IF;
  END IF;
  IF v_allowed[5] = ANY(SELECT jsonb_object_keys(p_fields)) THEN
    IF p_fields->>v_allowed[5] IS NOT NULL OR p_fields->v_allowed[5] IS NOT NULL THEN
      UPDATE public.profiles SET website = p_fields->>v_allowed[5] WHERE id = v_user;
    END IF;
  END IF;
  IF v_allowed[6] = ANY(SELECT jsonb_object_keys(p_fields)) THEN
    IF p_fields->>v_allowed[6] IS NOT NULL OR p_fields->v_allowed[6] IS NOT NULL THEN
      UPDATE public.profiles SET specialties = p_fields->>v_allowed[6] WHERE id = v_user;
    END IF;
  END IF;
  IF v_allowed[7] = ANY(SELECT jsonb_object_keys(p_fields)) THEN
    IF p_fields->>v_allowed[7] IS NOT NULL OR p_fields->v_allowed[7] IS NOT NULL THEN
      UPDATE public.profiles SET experience_years = p_fields->>v_allowed[7] WHERE id = v_user;
    END IF;
  END IF;
  IF v_allowed[8] = ANY(SELECT jsonb_object_keys(p_fields)) THEN
    IF p_fields->>v_allowed[8] IS NOT NULL OR p_fields->v_allowed[8] IS NOT NULL THEN
      UPDATE public.profiles SET hourly_rate_clp = p_fields->>v_allowed[8] WHERE id = v_user;
    END IF;
  END IF;
  IF v_allowed[9] = ANY(SELECT jsonb_object_keys(p_fields)) THEN
    IF p_fields->>v_allowed[9] IS NOT NULL OR p_fields->v_allowed[9] IS NOT NULL THEN
      UPDATE public.profiles SET contact_fee_clp = p_fields->>v_allowed[9] WHERE id = v_user;
    END IF;
  END IF;
  IF v_allowed[10] = ANY(SELECT jsonb_object_keys(p_fields)) THEN
    IF p_fields->>v_allowed[10] IS NOT NULL OR p_fields->v_allowed[10] IS NOT NULL THEN
      UPDATE public.profiles SET response_time = p_fields->>v_allowed[10] WHERE id = v_user;
    END IF;
  END IF;
  IF v_allowed[11] = ANY(SELECT jsonb_object_keys(p_fields)) THEN
    IF p_fields->>v_allowed[11] IS NOT NULL OR p_fields->v_allowed[11] IS NOT NULL THEN
      UPDATE public.profiles SET satisfaction_rate = p_fields->>v_allowed[11] WHERE id = v_user;
    END IF;
  END IF;
  IF v_allowed[12] = ANY(SELECT jsonb_object_keys(p_fields)) THEN
    IF p_fields->>v_allowed[12] IS NOT NULL OR p_fields->v_allowed[12] IS NOT NULL THEN
      UPDATE public.profiles SET certifications = p_fields->>v_allowed[12] WHERE id = v_user;
    END IF;
  END IF;
  IF v_allowed[13] = ANY(SELECT jsonb_object_keys(p_fields)) THEN
    IF p_fields->>v_allowed[13] IS NOT NULL OR p_fields->v_allowed[13] IS NOT NULL THEN
      UPDATE public.profiles SET bar_association_number = p_fields->>v_allowed[13] WHERE id = v_user;
    END IF;
  END IF;
  IF v_allowed[14] = ANY(SELECT jsonb_object_keys(p_fields)) THEN
    IF p_fields->>v_allowed[14] IS NOT NULL OR p_fields->v_allowed[14] IS NOT NULL THEN
      UPDATE public.profiles SET bar_number = p_fields->>v_allowed[14] WHERE id = v_user;
    END IF;
  END IF;
  IF v_allowed[15] = ANY(SELECT jsonb_object_keys(p_fields)) THEN
    IF p_fields->>v_allowed[15] IS NOT NULL OR p_fields->v_allowed[15] IS NOT NULL THEN
      UPDATE public.profiles SET education = p_fields->>v_allowed[15] WHERE id = v_user;
    END IF;
  END IF;
  IF v_allowed[16] = ANY(SELECT jsonb_object_keys(p_fields)) THEN
    IF p_fields->>v_allowed[16] IS NOT NULL OR p_fields->v_allowed[16] IS NOT NULL THEN
      UPDATE public.profiles SET university = p_fields->>v_allowed[16] WHERE id = v_user;
    END IF;
  END IF;
  IF v_allowed[17] = ANY(SELECT jsonb_object_keys(p_fields)) THEN
    IF p_fields->>v_allowed[17] IS NOT NULL OR p_fields->v_allowed[17] IS NOT NULL THEN
      UPDATE public.profiles SET profile_setup_completed = p_fields->>v_allowed[17] WHERE id = v_user;
    END IF;
  END IF;
  IF v_allowed[18] = ANY(SELECT jsonb_object_keys(p_fields)) THEN
    IF p_fields->>v_allowed[18] IS NOT NULL OR p_fields->v_allowed[18] IS NOT NULL THEN
      UPDATE public.profiles SET is_founder = p_fields->>v_allowed[18] WHERE id = v_user;
    END IF;
  END IF;

  RETURN jsonb_build_object('success', true, 'message', 'Perfil actualizado');
EXCEPTION
  WHEN others THEN
    -- Nunca exponer SQLERRM al cliente
    RETURN jsonb_build_object('success', false, 'error', 'INTERNAL_ERROR');
END;
$$;

--
-- 7. RPC: get_my_private_profile – devuelve solo los campos privados que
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
      'display_name', (SELECT display_name FROM public.profiles WHERE id = v_user),
      'bio',        (SELECT bio FROM public.profiles WHERE id = v_user),
      'phone',      (SELECT phone FROM public.profiles WHERE id = v_user),
      'location',   (SELECT location FROM public.profiles WHERE id = v_user),
      'website',    (SELECT website FROM public.profiles WHERE id = v_user),
      'specialties',(SELECT specialties FROM public.profiles WHERE id = v_user)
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

--
-- Fin de la migración de baseline de privacidad
--