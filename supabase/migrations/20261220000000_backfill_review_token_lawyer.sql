-- Backfill lawyer_id en review_tokens históricos creados antes de que el
-- edge function send-manual-review persistiera el abogado de forma explícita.
-- Solo tokens no usados y con appointment_id válido; se resuelve el perfil
-- abogado desde la cita (lawyer_id puede ser profiles.id o profiles.user_id).
UPDATE public.review_tokens AS rt
SET lawyer_id = resolved.lawyer_profile_id
FROM (
  SELECT rt2.id, p.id AS lawyer_profile_id
  FROM public.review_tokens AS rt2
  JOIN public.appointments AS a ON a.id = rt2.appointment_id
  JOIN LATERAL (
    SELECT p.id
    FROM public.profiles AS p
    WHERE p.role = 'lawyer'
      AND (p.id = a.lawyer_id OR p.user_id = a.lawyer_id)
    ORDER BY (p.id = a.lawyer_id) DESC, p.id
    LIMIT 1
  ) AS p ON true
  WHERE rt2.lawyer_id IS NULL
    AND rt2.used = false
    AND rt2.appointment_id IS NOT NULL
    AND rt2.appointment_id::text NOT LIKE '00000000-%'
) AS resolved
WHERE rt.id = resolved.id;
