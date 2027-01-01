// @vitest-environment node
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';

const LAWYER = '11111111-1111-4111-8111-111111111111';
const APPOINTMENT = '22222222-2222-4222-8222-222222222222';
let db;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE TABLE public.profiles(
      id uuid PRIMARY KEY,
      rating numeric DEFAULT 0,
      review_count integer DEFAULT 0,
      updated_at timestamptz DEFAULT now()
    );
    CREATE TABLE public.appointments(id uuid PRIMARY KEY);
    CREATE TABLE public.review_tokens(
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      appointment_id uuid NOT NULL REFERENCES public.appointments(id),
      token text NOT NULL UNIQUE,
      lawyer_id uuid REFERENCES public.profiles(id),
      used boolean NOT NULL DEFAULT false,
      used_at timestamptz,
      expires_at timestamptz NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE public.reviews(
      id uuid PRIMARY KEY,
      lawyer_id uuid NOT NULL REFERENCES public.profiles(id),
      appointment_id uuid NOT NULL REFERENCES public.appointments(id),
      rating integer NOT NULL,
      comment text,
      status text NOT NULL DEFAULT 'pending',
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
  `);
  const migration = readFileSync(new URL('../../supabase/migrations/20261216000000_verify_lawyer_privacy_baseline.sql', import.meta.url), 'utf8');
  const start = migration.indexOf('CREATE OR REPLACE FUNCTION public.submit_review_with_token');
  const end = migration.indexOf('$$;', start) + 3;
  expect(start).toBeGreaterThan(-1);
  await db.exec(migration.slice(start, end));
}, 30000);

afterAll(async () => db?.close());

describe('submit_review_with_token — cita real y token válido', () => {
  it('consume el token y guarda la reseña con appointment_id real', async () => {
    await db.query('INSERT INTO public.profiles(id) VALUES ($1)', [LAWYER]);
    await db.query('INSERT INTO public.appointments(id) VALUES ($1)', [APPOINTMENT]);
    await db.query(
      `INSERT INTO public.review_tokens(appointment_id, token, lawyer_id, expires_at)
       VALUES ($1, 'valid-token', $2, now() + interval '1 day')`,
      [APPOINTMENT, LAWYER],
    );

    const result = await db.query("SELECT public.submit_review_with_token('valid-token', 5, 'Excelente') AS result");
    expect(result.rows[0].result).toMatchObject({
      success: true,
      rating: 5,
      review_count: 1,
    });

    const review = await db.query('SELECT lawyer_id, appointment_id, rating, comment, status FROM public.reviews');
    expect(review.rows).toHaveLength(1);
    expect(review.rows[0]).toMatchObject({
      lawyer_id: LAWYER,
      appointment_id: APPOINTMENT,
      rating: 5,
      comment: 'Excelente',
      status: 'approved',
    });

    const token = await db.query("SELECT used, used_at FROM public.review_tokens WHERE token='valid-token'");
    expect(token.rows[0].used).toBe(true);
    expect(token.rows[0].used_at).toBeTruthy();

    const profile = await db.query('SELECT rating, review_count FROM public.profiles WHERE id=$1', [LAWYER]);
    expect(Number(profile.rows[0].rating)).toBe(5);
    expect(profile.rows[0].review_count).toBe(1);
  });

  it('token sin lawyer_id sigue rechazando con REVIEW_LAWYER_REQUIRED', async () => {
    await db.query(
      `INSERT INTO public.review_tokens(appointment_id, token, lawyer_id, expires_at)
       VALUES ($1, 'missing-lawyer', NULL, now() + interval '1 day')`,
      [APPOINTMENT],
    );
    const result = await db.query("SELECT public.submit_review_with_token('missing-lawyer', 4, NULL) AS result");
    expect(result.rows[0].result).toMatchObject({
      success: false,
      error: 'REVIEW_LAWYER_REQUIRED',
    });
  });
});
