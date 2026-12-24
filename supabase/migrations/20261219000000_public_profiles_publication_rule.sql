-- Ensure critical columns exist for the historical view contract.
-- These columns may be missing in databases that only received the v1 migration.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name = 'pjud_registry_match') THEN
    ALTER TABLE public.profiles ADD COLUMN pjud_registry_match boolean NOT NULL DEFAULT false;
    COMMENT ON COLUMN public.profiles.pjud_registry_match IS 'El RUT normalizado aparece en el registro publico de abogados del PJUD. No prueba titularidad de la cuenta.';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name = 'identity_verified') THEN
    ALTER TABLE public.profiles ADD COLUMN identity_verified boolean NOT NULL DEFAULT false;
    COMMENT ON COLUMN public.profiles.identity_verified IS 'La titularidad del RUT fue acreditada por revision manual/documental o proveedor externo confiable.';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name = 'identity_verification_status') THEN
    ALTER TABLE public.profiles ADD COLUMN identity_verification_status text NOT NULL DEFAULT 'pending'
      CHECK (identity_verification_status IN ('pending', 'verified', 'rejected'));
    COMMENT ON COLUMN public.profiles.identity_verification_status IS 'Estado actual de la verificación de identidad.';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name = 'case_count') THEN
    ALTER TABLE public.profiles ADD COLUMN case_count integer NOT NULL DEFAULT 0;
    COMMENT ON COLUMN public.profiles.case_count IS 'Cantidad de casos judicializados asociados al perfil del abogado.';
  END IF;
END$$;

-- Transición de datos: inicializar public_listing_enabled para los perfiles que
-- cumplían la política de publicación anterior (hourly_rate_clp > 0).
-- Este paso es idempotente: si la columna ya existe y contiene true, no cambia nada.
-- Si la columna es nueva (valor por defecto false), marca como publicados los perfiles
-- que la política anterior consideraba elegibles para el escaparate público.
UPDATE public.profiles
SET public_listing_enabled = true
WHERE role = 'lawyer'
  AND COALESCE(blocked, false) = false
  AND hourly_rate_clp > 0
  AND public_listing_enabled IS DISTINCT FROM true;

-- Vista compartida pública con contrato histórico de 38 columnas.
-- Deriva pjud_verified y verified usando identity_verified, tal como la definición original.
-- Filtro de publicación: solo abogados con public_listing_enabled = true y no bloqueados.
CREATE OR REPLACE VIEW public.public_profiles
WITH (security_barrier = true) AS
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

GRANT SELECT ON TABLE public.public_profiles
TO anon, authenticated;