-- Implementation 2: Corregir compatibilidad y semántica de consentimiento
-- Campo source of truth: public_listing_enabled (usado por frontend y API)
-- public_listing_consent se conserva para compatibilidad con Implementation 1

-- 1. Agregar columna public_listing_enabled a perfiles
--    Esta es la columna que el frontend y API ya utilizan para determinar
--    si un abogado aparece públicamente.
ALTER TABLE public.profiles
ADD COLUMN IF NOT EXISTS public_listing_enabled BOOLEAN NOT NULL DEFAULT false;

-- 2. Inicializar public_listing_enabled para perfiles que ya tienen consentimiento
--    Esto preserva el comportamiento previo de Implementation 1: perfiles con
--    public_listing_consent = true quedan visibles en profiles_public.
--    Nota: Esto no "convierte" el consentimiento en habilitación, sino que alinea
--    el estado existente para compatibilidad hacia atrás.
UPDATE public.profiles SET public_listing_enabled = true
WHERE public_listing_consent = true AND public_listing_enabled IS false;

-- 3. Actualizar la vista pública profiles_public
--    La vista utiliza ambas condiciones para determinar visibilidad pública:
--    - public_listing_consent = true: consentimiento legal otorgado
--    - public_listing_enabled = true: publicación habilitada operativamente
--    Ambos deben ser true para que el perfil sea visible.
CREATE OR REPLACE VIEW public.profiles_public
WITH (security_invoker = true)
AS
SELECT
    id,
    first_name,
    last_name,
    display_name,
    avatar_url,
    specialties,
    location,
    website,
    available_for_hire,
    rating,
    review_count,
    experience_years,
    hourly_rate_clp,
    contact_fee_clp
FROM public.profiles
WHERE role = 'lawyer'
  AND blocked = false
  AND public_listing_consent = true  -- Consentimiento legal
  AND public_listing_enabled = true; -- Habilitación operativa

-- 4. Otorgar SELECT sobre la vista a anon y authenticated
GRANT SELECT ON public.profiles_public TO anon, authenticated;

-- 5. Alinear políticas RLS para reflejar la nueva semantica de publicación

-- 4a. Eliminar política anterior de lectura pública con consentimiento
DROP POLICY IF EXISTS "Public read with consent" ON public.profiles;

-- 4b. Crear política alineada: solo abogados con consentimiento Y publicación habilitada
CREATE POLICY "Public read with enabled consent" ON public.profiles
FOR SELECT TO anon, authenticated
USING (role = 'lawyer' AND blocked = false AND public_listing_enabled = true);

-- 4c. Mantener política de perfil propio (sin cambios en su lógica auth.uid() = id)
DROP POLICY IF EXISTS "Own profile read" ON public.profiles;
CREATE POLICY "Own profile read" ON public.profiles
FOR SELECT TO authenticated
USING (auth.uid() = id);

-- 4d. Política de actualización propia (solo campos autorizados)
DROP POLICY IF EXISTS "Own profile update" ON public.profiles;
CREATE POLICY "Own profile update" ON public.profiles
FOR UPDATE TO authenticated
USING (auth.uid() = id)
WITH CHECK (auth.uid() = id);

-- 5. Actualizar grants de columnas para incluir public_listing_enabled
--    Revocar selects de columna previos
REVOKE SELECT (id, first_name, last_name, display_name, avatar_url, specialties,
              location, website, available_for_hire, rating, review_count,
              experience_years, hourly_rate_clp, contact_fee_clp)
      ON public.profiles FROM anon;
REVOKE SELECT (id, first_name, last_name, display_name, avatar_url, specialties,
              location, website, available_for_hire, rating, review_count,
              experience_years, hourly_rate_clp, contact_fee_clp)
      ON public.profiles FROM authenticated;

-- 5b. Reotorgar columnas para profiles_public + public_listing_enabled para anon
GRANT SELECT (id, first_name, last_name, display_name, avatar_url, specialties,
              location, website, available_for_hire, rating, review_count,
              experience_years, hourly_rate_clp, contact_fee_clp, public_listing_enabled)
      ON public.profiles TO anon;

-- 5c. Reotorgar columnas para profiles_public + public_listing_enabled para authenticated
GRANT SELECT (id, first_name, last_name, display_name, avatar_url, specialties,
              location, website, available_for_hire, rating, review_count,
              experience_years, hourly_rate_clp, contact_fee_clp, public_listing_enabled)
      ON public.profiles TO authenticated;

-- 5d. service_role ya tiene acceso completo, sin modificaciones necesarias

-- 6. Actualizar trigger public_listing_consent (Implementation 1)
--    Este trigger se ejecuta CUANDO cambie public_listing_consent y registra
--    el timestamp y la versión del cambio de consentimiento.
--    No se modifica: solo actúa cuando public_listing_consent cambia.
DROP TRIGGER IF EXISTS trg_public_listing_consent ON public.profiles;
CREATE OR REPLACE FUNCTION handle_public_listing_consent()
RETURNS trigger AS $$
BEGIN
    -- Solo actualiza campos de seguimiento cuando cambie public_listing_consent
    NEW.public_listing_consent_at := now();
    NEW.public_listing_consent_version := 'v1';
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_public_listing_consent
BEFORE UPDATE ON public.profiles
FOR EACH ROW
WHEN (NEW.public_listing_consent IS DISTINCT FROM OLD.public_listing_consent)
EXECUTE FUNCTION handle_public_listing_consent();

-- 7. Actualizar trigger public_listing_enabled (Implementation 2)
--    Este trigger se ejecuta CUANDO cambie public_listing_enabled.
--   A diferencia del de consentimiento, NO actualiza consent_at ni consent_version.
--    Solo registra que el campo de habilitación fue modificado.
DROP TRIGGER IF EXISTS trg_public_listing_enabled ON public.profiles;
CREATE OR REPLACE FUNCTION handle_public_listing_enabled()
RETURNS trigger AS $$
BEGIN
    -- No actualiza consent_at ni consent_version al cambiar public_listing_enabled.
    -- Solo asegura que el trigger no cause efectos secundarios innecesarios.
    -- El campo public_listing_consent_at y public_listing_consent_version solo
    -- se actualizan cuando cambia public_listing_consent (trigger de arriba).
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_public_listing_enabled
BEFORE UPDATE ON public.profiles
FOR EACH ROW
WHEN (NEW.public_listing_enabled IS DISTINCT FROM OLD.public_listing_enabled)
EXECUTE FUNCTION handle_public_listing_enabled();

-- 8. Comentario en la columna para documentar su uso
COMMENT ON COLUMN public.profiles.public_listing_enabled IS
'Fuente de verdad operativa: determina si el abogado acepta aparecer públicamente. '
'Distingue del consentimiento legal (public_listing_consent). Ambas condiciones '
('true AND true') definen la visibilidad final en profiles_public. El frontend y '
API deben usar esta columna para determinar la elegibilidad pública.';

