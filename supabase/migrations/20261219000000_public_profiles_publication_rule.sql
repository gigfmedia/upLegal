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
    pjud_verified,
    created_at,
    updated_at,
    rating,
    review_count,
    verified,
    is_founder,
    experience_years
FROM public.profiles
WHERE role = 'lawyer'
  AND COALESCE(blocked, false) = false
  AND hourly_rate_clp > 0;

GRANT SELECT ON TABLE public.public_profiles
TO anon, authenticated;
