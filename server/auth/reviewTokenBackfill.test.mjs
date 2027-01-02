// @vitest-environment node
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';

const PROFILE_ID = '11111111-1111-4111-8111-111111111111';
const LAWYER_AUTH = '22222222-2222-4222-8222-222222222222';
const APPOINTMENT_BY_PROFILE = '33333333-3333-4333-8333-333333333333';
const APPOINTMENT_BY_AUTH = '44444444-4444-4444-8444-444444444444';
const ZERO_APPOINTMENT = '00000000-0000-0000-0000-000000000000';
let db;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE TABLE public.profiles(
      id uuid PRIMARY KEY,
      user_id uuid NOT NULL,
      role text
    );
    CREATE TABLE public.appointments(
      id uuid PRIMARY KEY,
      lawyer_id uuid
    );
    CREATE TABLE public.review_tokens(
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      appointment_id uuid,
      lawyer_id uuid,
      token text NOT NULL,
      used boolean NOT NULL DEFAULT false
    );
  `);

  await db.query('INSERT INTO public.profiles(id, user_id, role) VALUES ($1, $2, $3)', [PROFILE_ID, LAWYER_AUTH, 'lawyer']);
  await db.query('INSERT INTO public.appointments(id, lawyer_id) VALUES ($1, $2)', [APPOINTMENT_BY_PROFILE, PROFILE_ID]);
  await db.query('INSERT INTO public.appointments(id, lawyer_id) VALUES ($1, $2)', [APPOINTMENT_BY_AUTH, LAWYER_AUTH]);

  const insertToken = (token, appointmentId, used = false) => db.query(
    'INSERT INTO public.review_tokens(token, appointment_id, lawyer_id, used) VALUES ($1, $2, NULL, $3)',
    [token, appointmentId, used],
  );
  await insertToken('by-profile-id', APPOINTMENT_BY_PROFILE);
  await insertToken('by-auth-id', APPOINTMENT_BY_AUTH);
  await insertToken('already-used', APPOINTMENT_BY_PROFILE, true);
  await insertToken('zero-appointment', ZERO_APPOINTMENT);
  await insertToken('unrelated-appointment', null);

  const migration = readFileSync(
    new URL('../../supabase/migrations/20261220000000_backfill_review_token_lawyer.sql', import.meta.url),
    'utf8',
  );
  await db.exec(migration);
}, 30000);

afterAll(async () => db?.close());

describe('backfill review_tokens.lawyer_id desde appointments', () => {
  it('resuelve tokens no usados por profiles.id o profiles.user_id', async () => {
    const result = await db.query(
      "SELECT token, lawyer_id FROM public.review_tokens WHERE token IN ('by-profile-id', 'by-auth-id') ORDER BY token",
    );
    expect(result.rows).toEqual([
      { token: 'by-auth-id', lawyer_id: PROFILE_ID },
      { token: 'by-profile-id', lawyer_id: PROFILE_ID },
    ]);
  });

  it('no toca tokens usados ni citas inválidas o inexistentes', async () => {
    const result = await db.query(
      "SELECT token, lawyer_id FROM public.review_tokens WHERE token IN ('already-used', 'zero-appointment', 'unrelated-appointment') ORDER BY token",
    );
    expect(result.rows).toEqual([
      { token: 'already-used', lawyer_id: null },
      { token: 'unrelated-appointment', lawyer_id: null },
      { token: 'zero-appointment', lawyer_id: null },
    ]);
  });
});
