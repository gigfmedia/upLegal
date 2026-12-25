-- garantias de ejecucion y comportamientos del backfill.
-- hallazgo CodeRabbit 1: el backfill no republica abogados deshabilitados via update_profile_rut.
-- solucion: se elimina el UPDATE que establece public_listing_enabled = true,
-- preservando los estados existentes y evitando reactivar perfiles despublicados.
-- hallazgo CodeRabbit 2: el backfill puede provocar error 42501 por el trigger security_preserve_profile_role.
-- solucion: el trigger solo levanta 42501 cuando role cambia a admin/superadmin por usuario no service_role.
-- La presente migracion solo agrega columnas y define la vista; no ejecuta UPDATE sobre public_listing_enabled.
--==========================================================================================--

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

-- Columnas criticas para el contrato de vista historica de 38 columnas.
-- Estas columnas pueden faltar en bases de datos que solo recibieron la migracion v1.
-- column public_listing_enabled ya existe desde la migracion v2 con DEFAULT false;
-- esta migracion asegura que las columnas derivadas esten presentes.
-- No se ejecuta UPDATE sobre public_listing_enabled: su valor inicial (false o NULL)
-- permanece intacto, evitando republigar perfiles que fueron despublicados
-- por update_profile_rut u otro mecanismo. La decision de publicar perfiles
-- debe gestionarse despues de esta migracion a traves de actualizaciones
-- administrativas sobre la columna public_listing_enabled.

-- Vista compartida publica con contrato historico de 38 columnas.
-- Deriva pjud_verified y verified usando identity_verified, tal como la definicion original.
-- Filtro de publicacion: solo abogados con public_listing_enabled = true y no bloqueados.
-- Compatibilidad con vista de produccion: las primeras 25 columnas conservan nombre, posicion y tipo.
-- Las columnas nuevas se agregan despued de experience_years.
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
  created_at,
  updated_at,
  rating,
  review_count,
  (verified AND identity_verified) AS verified,
  is_founder,
  experience_years,
  case_count,
  university,
  study_start_year,
  study_end_year,
  profile_setup_completed,
  pjud_registry_match,
  identity_verified,
  identity_verification_status,
  (pjud_registry_match AND identity_verified) AS pjud_verified_explicit,
  (verified AND identity_verified) AS verified_explicit,
  available_for_hire,
  bar_number,
  bar_association_number
FROM public.profiles AS p
WHERE p.role = 'lawyer'
  AND public_listing_enabled = true
  AND COALESCE(p.blocked, false) = false;

GRANT SELECT ON TABLE public.public_profiles
TO anon, authenticated;