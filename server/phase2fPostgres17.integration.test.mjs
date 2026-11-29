// @vitest-environment node
// Validación local en PostgreSQL 17 real (Docker). Se omite si Docker o la
// imagen postgres:17-alpine no están disponibles. No usa producción.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { Client } from 'pg';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const hotfix = read('supabase/migrations/20261125100000_phase2f_payment_events_privilege_hotfix.sql');
const eligibility = read('supabase/migrations/20261125120000_phase2f_payout_eligibility.sql');
const compatibility = read('supabase/migrations/20261127120000_phase2f_integrity_compatibility.sql');
const enforcement = read('supabase/migrations/20261128120000_phase2f_integrity_enforcement.sql');
const basePayments = read('supabase/migrations/20240927020000_create_payments_tables.sql')
  .match(/CREATE TABLE[\s\S]*?\n\);/)[0]
  .replaceAll('uuid_generate_v4()', 'gen_random_uuid()');
const extensions = read('supabase/migrations/20241125150000_platform_settings_and_payouts.sql');

const ADMIN = '00000000-0000-4000-a000-000000000201';
const USER = '00000000-0000-4000-a000-000000000202';
const OTHER = '00000000-0000-4000-a000-000000000203';
const LAWYER = '00000000-0000-4000-a000-000000000204';
const PAYMENT = '00000000-0000-4000-a000-000000000211';

const dockerAvailable = (() => {
  try {
    execFileSync('docker', ['image', 'inspect', 'postgres:17-alpine'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

let containerName;
let hostPort;
let baseClient;
const clients = [];

function docker(args, options = {}) {
  return execFileSync('docker', args, { encoding: 'utf8', ...options }).trim();
}

async function connectWithRetry(config, attempts = 80) {
  let lastError;
  for (let i = 0; i < attempts; i += 1) {
    const client = new Client(config);
    try {
      await client.connect();
      clients.push(client);
      return client;
    } catch (error) {
      lastError = error;
      await client.end().catch(() => {});
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  throw lastError;
}

async function createDatabase(name) {
  await baseClient.query(`CREATE DATABASE ${name}`);
  return connectWithRetry({
    host: '127.0.0.1',
    port: hostPort,
    user: 'postgres',
    password: 'postgres',
    database: name,
  });
}

async function asRole(client, role, fn, { uid = null } = {}) {
  await client.query(`SET ROLE ${role}`);
  if (uid) {
    await client.query("SELECT set_config('test.uid', $1, false)", [uid]);
  }
  try {
    return await fn();
  } finally {
    await client.query('RESET ROLE');
    await client.query('RESET test.uid');
  }
}

async function applyBaseSchema(client) {
  await client.query(`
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
  await client.query(basePayments);
  await client.query(extensions.match(/ALTER TABLE public.payments[\s\S]*?;/)[0]);
  await client.query(`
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
  await client.query(
    'INSERT INTO auth.users (id) VALUES ($1), ($2), ($3), ($4)',
    [ADMIN, USER, OTHER, LAWYER]
  );
  await client.query(
    'INSERT INTO public.profiles (user_id, role) VALUES ($1, $2), ($3, $4)',
    [ADMIN, 'admin', USER, 'user']
  );
}

async function insertPayment(client, providerPaymentId = 'mp_pg17') {
  await client.query(
    `INSERT INTO public.payments (
       id, user_id, lawyer_id, amount, platform_fee, lawyer_amount, currency, status, metadata
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [
      PAYMENT,
      USER,
      LAWYER,
      50000,
      10000,
      40000,
      'CLP',
      'succeeded',
      JSON.stringify({ provider: 'mercadopago', provider_payment_id: providerPaymentId }),
    ]
  );
}

async function payment(client) {
  return (await client.query(
    `SELECT payout_eligible, confirmation_source, payment_gateway_id
     FROM public.payments WHERE id = $1`,
    [PAYMENT]
  )).rows[0];
}

async function eventCount(client) {
  return (await client.query('SELECT count(*)::int AS n FROM public.payment_events')).rows[0].n;
}

describe.skipIf(!dockerAvailable)('FASE 2F — PostgreSQL 17 local', { timeout: 120_000 }, () => {
  beforeAll(async () => {
    containerName = `uplegal-phase2f-pg17-${process.pid}`;
    try {
      docker(['rm', '-f', containerName], { stdio: 'ignore' });
    } catch {
      // No container previo.
    }
    docker([
      'run', '-d', '--rm', '--name', containerName,
      '-e', 'POSTGRES_PASSWORD=postgres',
      '-p', '127.0.0.1::5432',
      'postgres:17-alpine',
    ]);

    hostPort = await (async () => {
      for (let i = 0; i < 40; i += 1) {
        try {
          const value = docker(['port', containerName, '5432/tcp']);
          if (value) return Number(value.split(':').pop());
        } catch {
          // Aún arrancando.
        }
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      throw new Error('No se pudo resolver el puerto de PostgreSQL 17');
    })();

    baseClient = await connectWithRetry({
      host: '127.0.0.1',
      port: hostPort,
      user: 'postgres',
      password: 'postgres',
      database: 'postgres',
    });
    await baseClient.query(`
      CREATE ROLE anon NOLOGIN;
      CREATE ROLE authenticated NOLOGIN;
      CREATE ROLE service_role NOLOGIN BYPASSRLS;
    `);
  }, 60_000);

  afterAll(async () => {
    await Promise.all(clients.map((client) => client.end().catch(() => {})));
    if (containerName) {
      try {
        docker(['rm', '-f', containerName], { stdio: 'ignore' });
      } catch {
        // Contenedor ya eliminado.
      }
    }
  }, 60_000);

  it('compatibilidad: el webhook legacy service_role sigue insertando success', async () => {
    const client = await createDatabase('phase2f_compat');
    await applyBaseSchema(client);
    await client.query(hotfix);
    await client.query(eligibility);
    await client.query(compatibility);
    await insertPayment(client, 'mp_compat');

    await asRole(client, 'service_role', () =>
      client.query(
        `INSERT INTO public.payment_events (event_type, payment_id, status, metadata)
         VALUES ('success', 'mp_compat', 'completed', '{"source":"webhook"}'::jsonb)`
      )
    );

    expect(await eventCount(client)).toBe(1);
    await expect(payment(client)).resolves.toMatchObject({
      payout_eligible: true,
      confirmation_source: 'mercadopago_webhook',
      payment_gateway_id: 'mp_compat',
    });
  });

  it('enforcement: bloquea success directo, permite RPC y conserva lectura admin', async () => {
    const client = await createDatabase('phase2f_enforce');
    await applyBaseSchema(client);
    await client.query(hotfix);
    await client.query(eligibility);
    await client.query(compatibility);
    await client.query(enforcement);
    await insertPayment(client, 'mp_enforce');

    await expect(
      asRole(client, 'service_role', () =>
        client.query(
          `INSERT INTO public.payment_events (event_type, payment_id, status, metadata)
           VALUES ('success', 'mp_enforce', 'completed', '{"source":"webhook"}'::jsonb)`
        )
      )
    ).rejects.toMatchObject({ code: '42501' });

    await asRole(client, 'service_role', () =>
      client.query("SELECT public.record_webhook_payment_event('mp_enforce', 50000, NULL, NULL, '{}'::jsonb)")
    );

    expect(await eventCount(client)).toBe(1);
    await expect(payment(client)).resolves.toMatchObject({
      payout_eligible: true,
      confirmation_source: 'mercadopago_webhook',
      payment_gateway_id: 'mp_enforce',
    });

    const adminRows = await asRole(client, 'authenticated', async () => {
      return (await client.query('SELECT id FROM public.payment_events')).rows;
    }, { uid: ADMIN });
    expect(adminRows).toHaveLength(1);

    const userRows = await asRole(client, 'authenticated', async () => {
      return (await client.query('SELECT id FROM public.payment_events')).rows;
    }, { uid: USER });
    expect(userRows).toHaveLength(0);

    await expect(
      asRole(client, 'anon', () => client.query('SELECT id FROM public.payment_events'))
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      asRole(client, 'authenticated', () => client.query('TRUNCATE public.payments'))
    ).rejects.toMatchObject({ code: '42501' });
  });
});
