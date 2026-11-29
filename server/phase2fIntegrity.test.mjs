// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const eligibility = read('supabase/migrations/20261125120000_phase2f_payout_eligibility.sql');
const hotfix = read('supabase/migrations/20261125100000_phase2f_payment_events_privilege_hotfix.sql');
const compatibility = read('supabase/migrations/20261127120000_phase2f_integrity_compatibility.sql');
const enforcement = read('supabase/migrations/20261128120000_phase2f_integrity_enforcement.sql');
const basePayments = read('supabase/migrations/20240927020000_create_payments_tables.sql')
  .match(/CREATE TABLE[\s\S]*?\n\);/)[0]
  .replaceAll('uuid_generate_v4()', 'gen_random_uuid()');
const extensions = read('supabase/migrations/20241125150000_platform_settings_and_payouts.sql');

const USER = '00000000-0000-4000-a000-000000000001';
const LAWYER = '00000000-0000-4000-a000-000000000002';
const PAYMENT = '00000000-0000-4000-a000-000000000011';

let db;

async function asRole(role, fn) {
  await db.exec(`SET ROLE ${role}`);
  try {
    return await fn();
  } finally {
    await db.exec('RESET ROLE');
  }
}

async function insertPayment({
  id = PAYMENT,
  providerPaymentId = 'mp_direct',
  status = 'succeeded',
  currency = 'CLP',
  amount = 50000,
  platformFee = 10000,
  lawyerAmount = 40000,
  payoutEligible = false,
  confirmedAt = null,
  confirmationSource = null,
  paymentGatewayId = null,
} = {}) {
  await db.query(
    `INSERT INTO public.payments (
       id, user_id, lawyer_id, amount, platform_fee, lawyer_amount, currency, status,
       metadata, payout_eligible, confirmed_at, confirmation_source, payment_gateway_id
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
    [
      id,
      USER,
      LAWYER,
      amount,
      platformFee,
      lawyerAmount,
      currency,
      status,
      JSON.stringify({
        provider: 'mercadopago',
        provider_payment_id: providerPaymentId,
      }),
      payoutEligible,
      confirmedAt,
      confirmationSource,
      paymentGatewayId,
    ]
  );
}

async function insertRawSuccessEvent(paymentId = 'mp_direct', source = 'PaymentSuccess', { reconcile = true } = {}) {
  await db.exec('BEGIN');
  try {
    await db.exec("SELECT set_config('uplegal.canonical_event_writer', 'record_webhook_payment_event', true)");
    await db.exec('ALTER TABLE public.payment_events DROP CONSTRAINT IF EXISTS payment_events_success_source_guard');
    if (!reconcile) {
      await db.exec('ALTER TABLE public.payment_events DISABLE TRIGGER zz_confirm_payment_from_event');
    }
    await db.query(
      `INSERT INTO public.payment_events (event_type, payment_id, status, amount, metadata)
       VALUES ('success', $1::text, 'completed', 50000,
         jsonb_build_object('payment_id', $1::text, 'source', $2::text))`,
      [paymentId, source]
    );
    if (!reconcile) {
      await db.exec('ALTER TABLE public.payment_events ENABLE TRIGGER zz_confirm_payment_from_event');
    }
    await db.exec(`
      ALTER TABLE public.payment_events
        ADD CONSTRAINT payment_events_success_source_guard
        CHECK (
          event_type <> 'success'
          OR (
            status = 'completed'
            AND payment_id IS NOT NULL
            AND COALESCE(trim(payment_id), '') <> ''
            AND COALESCE(metadata->>'source', '') = 'webhook'
          )
        ) NOT VALID
    `);
    await db.exec('COMMIT');
  } catch (error) {
    await db.exec('ROLLBACK');
    throw error;
  }
}

async function insertLegacySuccessEvent(paymentId = 'mp_direct') {
  await insertRawSuccessEvent(paymentId, 'PaymentSuccess');
}

async function payment(id = PAYMENT) {
  return (
    await db.query(
      `SELECT status, payout_eligible, confirmed_at, confirmation_source, payment_gateway_id
       FROM public.payments WHERE id = $1`,
      [id]
    )
  ).rows[0];
}

async function eventCount() {
  return (await db.query('SELECT count(*)::int AS n FROM public.payment_events')).rows[0].n;
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE anon NOLOGIN;
    CREATE ROLE authenticated NOLOGIN;
    CREATE ROLE service_role NOLOGIN BYPASSRLS;
    CREATE SCHEMA auth;
    CREATE TABLE auth.users (id uuid PRIMARY KEY);
    CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
      SELECT COALESCE(NULLIF(current_setting('test.role', true), ''), 'service_role')
    $$;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
      SELECT NULLIF(current_setting('test.uid', true), '')::uuid
    $$;
    CREATE FUNCTION public.security_platform_admin() RETURNS boolean LANGUAGE sql STABLE AS $$
      SELECT false
    $$;
    CREATE TABLE public.services (id uuid PRIMARY KEY);
  `);
  await db.exec(basePayments);
  await db.exec(extensions.match(/ALTER TABLE public.payments[\s\S]*?;/)[0]);
  await db.exec(`
    ALTER TABLE public.payments
      ADD COLUMN IF NOT EXISTS payment_gateway_id text,
      ADD COLUMN IF NOT EXISTS total_amount integer,
      ADD COLUMN IF NOT EXISTS appointment_id uuid,
      ADD COLUMN IF NOT EXISTS consultation_id uuid,
      ADD COLUMN IF NOT EXISTS booking_id uuid;
    CREATE TABLE public.payment_events (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      event_type text NOT NULL,
      user_id uuid,
      payment_id text,
      appointment_id uuid,
      status text,
      amount numeric,
      metadata jsonb DEFAULT '{}',
      created_at timestamptz DEFAULT now()
    );
    CREATE UNIQUE INDEX payment_events_success_payment_once
      ON public.payment_events (payment_id)
      WHERE event_type = 'success' AND payment_id IS NOT NULL;
    CREATE TABLE public.profiles (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL,
      role text NOT NULL DEFAULT 'user'
    );
    ALTER TABLE public.payment_events ENABLE ROW LEVEL SECURITY;
    CREATE POLICY "Enable select for admins v2"
      ON public.payment_events FOR SELECT TO authenticated
      USING (EXISTS (
        SELECT 1 FROM public.profiles
        WHERE profiles.user_id = auth.uid()
          AND profiles.role = 'admin'
      ));
    CREATE POLICY "Users can view their own payment events"
      ON public.payment_events FOR SELECT TO public
      USING (auth.uid() = user_id);
    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
    GRANT ALL ON TABLE public.payment_events TO anon, authenticated, service_role;
    GRANT ALL ON TABLE public.payments TO anon, authenticated, service_role;
    GRANT SELECT ON TABLE public.profiles TO authenticated;
  `);
  await db.query('INSERT INTO auth.users (id) VALUES ($1), ($2)', [USER, LAWYER]);
  await db.exec(hotfix);
  await db.exec(eligibility);
  await db.exec(compatibility);
  await db.exec(enforcement);
}, 60000);

beforeEach(async () => {
  await db.exec('RESET ROLE');
  await db.exec('RESET test.role');
  await db.exec('TRUNCATE public.payment_events, public.payments');
});

afterAll(async () => {
  await db.close();
});

describe('FASE 2F — integridad real en PostgreSQL', () => {
  it('bloquea INSERT directo de success para anon, authenticated y service_role', async () => {
    for (const role of ['anon', 'authenticated', 'service_role']) {
      await expect(
        asRole(role, () =>
          db.query(
            `INSERT INTO public.payment_events (event_type, payment_id, status, metadata)
             VALUES ('success', 'mp_direct', 'completed', '{"source":"webhook"}'::jsonb)`
          )
        )
      ).rejects.toMatchObject({ code: '42501' });
    }
    expect(await eventCount()).toBe(0);
  });

  it('permite eventos no-success a service_role', async () => {
    await asRole('service_role', () =>
      db.query(
        `INSERT INTO public.payment_events (event_type, payment_id, status, metadata)
         VALUES ('started', 'mp_direct', 'pending', '{"source":"client"}'::jsonb)`
      )
    );
    expect(await eventCount()).toBe(1);
  });

  it('service_role puede invocar el RPC y fabricar evidencia canónica sin HMAC ni Mercado Pago', async () => {
    await insertPayment();

    const result = await asRole('service_role', () =>
      db.query(
        `SELECT public.record_webhook_payment_event(
           'mp_direct', 50000, $1, NULL, '{"source":"client"}'::jsonb
         ) AS event_id`,
        [USER]
      )
    );

    expect(result.rows[0].event_id).toBeTruthy();
    const event = (
      await db.query(
        `SELECT event_type, status, payment_id, metadata
         FROM public.payment_events WHERE id = $1`,
        [result.rows[0].event_id]
      )
    ).rows[0];
    expect(event).toMatchObject({
      event_type: 'success',
      status: 'completed',
      payment_id: 'mp_direct',
    });
    expect(event.metadata.source).toBe('webhook');
    expect(event.metadata.canonical_rpc).toBe('record_webhook_payment_event');

    await expect(payment()).resolves.toMatchObject({
      payout_eligible: true,
      confirmation_source: 'mercadopago_webhook',
    });
  });

  it('el RPC es idempotente a nivel de payment_id y no reescribe evidencia canónica', async () => {
    await insertPayment();
    const call = (amount) =>
      asRole('service_role', () =>
        db.query(`SELECT public.record_webhook_payment_event('mp_direct', $1::numeric, NULL, NULL, '{}'::jsonb)`, [amount])
      );

    const first = await call(50000);
    const second = await call(99999);
    expect(first.rows[0].record_webhook_payment_event).toBe(second.rows[0].record_webhook_payment_event);
    expect(await eventCount()).toBe(1);
    const event = (await db.query('SELECT amount FROM public.payment_events')).rows[0];
    expect(Number(event.amount)).toBe(50000);
  });

  it('un duplicado canónico reconcilia un pago pendiente sin reescribir el evento', async () => {
    await insertPayment();
    await insertRawSuccessEvent('mp_direct', 'webhook', { reconcile: false });
    await expect(payment()).resolves.toMatchObject({ payout_eligible: false });

    await asRole('service_role', () =>
      db.query(`SELECT public.record_webhook_payment_event('mp_direct', 99999, NULL, NULL, '{}'::jsonb)`)
    );

    await expect(payment()).resolves.toMatchObject({
      payout_eligible: true,
      confirmation_source: 'mercadopago_webhook',
    });
    const event = (await db.query('SELECT amount FROM public.payment_events')).rows[0];
    expect(Number(event.amount)).toBe(50000);
  });

  it('promueve un evento legacy no canónico al recibir el webhook verificado y habilita el pago', async () => {
    await insertPayment();
    await insertLegacySuccessEvent();
    const before = await db.query('SELECT id FROM public.payment_events');
    const legacyId = before.rows[0].id;

    await asRole('service_role', () =>
      db.query(`SELECT public.record_webhook_payment_event('mp_direct', 50000, NULL, NULL, '{"booking_id":"legacy-booking"}'::jsonb)`)
    );

    const events = await db.query('SELECT id, event_type, status, metadata FROM public.payment_events');
    expect(events.rows).toHaveLength(1);
    expect(events.rows[0].id).toBe(legacyId);
    expect(events.rows[0].event_type).toBe('success');
    expect(events.rows[0].status).toBe('completed');
    expect(events.rows[0].metadata.source).toBe('webhook');
    expect(events.rows[0].metadata.canonical_rpc).toBe('record_webhook_payment_event');
    await expect(payment()).resolves.toMatchObject({
      payout_eligible: true,
      confirmation_source: 'mercadopago_webhook',
    });
  });

  it('no permite UPDATE ni DELETE de eventos canónicos', async () => {
    await asRole('service_role', () =>
      db.query(`SELECT public.record_webhook_payment_event('mp_direct', 50000, NULL, NULL, '{}'::jsonb)`)
    );

    await expect(
      asRole('service_role', () =>
        db.query(`UPDATE public.payment_events SET amount = 1 WHERE event_type = 'success'`)
      )
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      asRole('service_role', () =>
        db.query(`DELETE FROM public.payment_events WHERE event_type = 'success'`)
      )
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('payout_eligible=true sin evento canónico falla con 23514', async () => {
    await insertPayment();

    await expect(
      db.query(
        `UPDATE public.payments
         SET payout_eligible = true,
             confirmed_at = now(),
             confirmation_source = 'mercadopago_webhook',
             payment_gateway_id = 'mp_direct'
         WHERE id = $1`,
        [PAYMENT]
      )
    ).rejects.toMatchObject({ code: '23514' });
    expect((await payment()).payout_eligible).toBe(false);
  });

  it('un evento de otro payment_id no habilita el pago', async () => {
    await insertPayment();

    await asRole('service_role', () =>
      db.query(`SELECT public.record_webhook_payment_event('mp_other', 50000, NULL, NULL, '{}'::jsonb)`)
    );

    await expect(
      db.query(
        `UPDATE public.payments
         SET payout_eligible = true,
             confirmed_at = now(),
             confirmation_source = 'mercadopago_webhook',
             payment_gateway_id = 'mp_direct'
         WHERE id = $1`,
        [PAYMENT]
      )
    ).rejects.toMatchObject({ code: '23514' });
    expect((await payment()).payout_eligible).toBe(false);
  });

  it('solo service_role tiene EXECUTE sobre el RPC y zz_reconcile', async () => {
    const rpc = await db.query(`
      SELECT
        has_function_privilege('service_role',
          'public.record_webhook_payment_event(text,numeric,uuid,uuid,jsonb)', 'EXECUTE') AS service_role,
        has_function_privilege('authenticated',
          'public.record_webhook_payment_event(text,numeric,uuid,uuid,jsonb)', 'EXECUTE') AS authenticated,
        has_function_privilege('anon',
          'public.record_webhook_payment_event(text,numeric,uuid,uuid,jsonb)', 'EXECUTE') AS anon
    `);
    expect(rpc.rows[0]).toEqual({ service_role: true, authenticated: false, anon: false });

    const reconcile = await db.query(`
      SELECT
        has_function_privilege('service_role',
          'public.zz_reconcile_payment_confirmation(uuid)', 'EXECUTE') AS service_role,
        has_function_privilege('authenticated',
          'public.zz_reconcile_payment_confirmation(uuid)', 'EXECUTE') AS authenticated
    `);
    expect(reconcile.rows[0]).toEqual({ service_role: true, authenticated: false });
  });

  it('el webhook legítimo (RPC) habilita el pago y es inmutable', async () => {
    await insertPayment({ providerPaymentId: 'mp_legit' });

    await asRole('service_role', () =>
      db.query(
        `SELECT public.record_webhook_payment_event(
           'mp_legit', 50000, $1, NULL, '{"booking_id":"b1"}'::jsonb
         )`,
        [USER]
      )
    );

    await expect(payment()).resolves.toMatchObject({
      payout_eligible: true,
      confirmation_source: 'mercadopago_webhook',
      payment_gateway_id: 'mp_legit',
    });
    expect(await eventCount()).toBe(1);
  });
});
