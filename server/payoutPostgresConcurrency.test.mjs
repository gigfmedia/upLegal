// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import net from 'node:net';
import pg from 'pg';

const { Client } = pg;
const A = '00000000-0000-4000-a000-000000000001';
const B = '00000000-0000-4000-a000-000000000002';
const P1 = '00000000-0000-4000-a000-000000000011';
const P2 = '00000000-0000-4000-a000-000000000012';
const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const eligibilityMigration = read('supabase/migrations/20261125120000_phase2f_payout_eligibility.sql');
const claimMigration = read('supabase/migrations/20261130120000_payout_claim_transactional.sql');
const recoveryMigration = read('supabase/migrations/20261201120000_payout_claim_recovery_exclusivity.sql');
const gatewayMigration = read('supabase/migrations/20261202120000_payout_gateway_uniqueness_and_immutability.sql');
const hasDocker = spawnSync('docker', ['info'], { stdio: 'ignore' }).status === 0;
const externalUrl = process.env.PAYOUT_TEST_DATABASE_URL;
const canRun = externalUrl
  ? process.env.PAYOUT_TEST_ALLOW_RESET === '1'
  : hasDocker;
const suite = canRun ? describe : describe.skip;

let databaseUrl = externalUrl;
let containerName;
let admin;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function freePort() {
  return await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function waitForPostgres(url, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    const client = new Client({ connectionString: url });
    try {
      await client.connect();
      await client.query('SELECT 1');
      await client.end();
      return;
    } catch (error) {
      lastError = error;
      await client.end().catch(() => {});
      await sleep(500);
    }
  }
  throw new Error(`PostgreSQL did not become ready: ${lastError?.message ?? 'timeout'}`);
}

async function startPostgres() {
  const port = await freePort();
  containerName = `uplegal-payout-pg-${process.pid}-${Date.now()}`;
  const started = spawnSync('docker', [
    'run', '--rm', '-d',
    '--name', containerName,
    '-e', 'POSTGRES_PASSWORD=payout_test',
    '-e', 'POSTGRES_DB=payout_test',
    '-p', `127.0.0.1:${port}:5432`,
    'postgres:17-alpine',
  ], { encoding: 'utf8' });
  if (started.status !== 0) {
    throw new Error(`docker run failed: ${started.stderr || started.stdout}`);
  }
  const url = `postgres://postgres:payout_test@127.0.0.1:${port}/payout_test`;
  await waitForPostgres(url);
  return url;
}

async function applySchema(url) {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    await client.query('CREATE EXTENSION IF NOT EXISTS pgcrypto;');
    for (const role of ['anon', 'authenticated', 'service_role']) {
      await client.query(`DO $$ BEGIN CREATE ROLE ${role} NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;`);
    }
    await client.query(`
      CREATE SCHEMA IF NOT EXISTS auth;
      CREATE TABLE IF NOT EXISTS auth.users(id uuid primary key);
      CREATE TABLE IF NOT EXISTS public.services(id uuid primary key);
      CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
        SELECT COALESCE(NULLIF(current_setting('test.role', true), ''), 'service_role')
      $$;
      CREATE OR REPLACE FUNCTION public.security_platform_admin() RETURNS boolean LANGUAGE sql STABLE AS $$
        SELECT false
      $$;
    `);

    const payments = read('supabase/migrations/20240927020000_create_payments_tables.sql').match(/CREATE TABLE[\s\S]*?\n\);/)[0];
    const extensions = read('supabase/migrations/20241125150000_platform_settings_and_payouts.sql');
    await client.query(payments.replaceAll('uuid_generate_v4()', 'gen_random_uuid()'));
    await client.query(extensions.match(/ALTER TABLE public\.payments[\s\S]*?;/)[0]);
    await client.query(extensions.match(/CREATE TABLE IF NOT EXISTS public\.payout_logs[\s\S]*?\n\);/)[0].replaceAll('uuid_generate_v4()', 'gen_random_uuid()'));
    await client.query(`
      ALTER TABLE public.payments
        ADD COLUMN IF NOT EXISTS payment_gateway_id text,
        ADD COLUMN IF NOT EXISTS total_amount integer,
        ADD COLUMN IF NOT EXISTS appointment_id uuid,
        ADD COLUMN IF NOT EXISTS consultation_id uuid,
        ADD COLUMN IF NOT EXISTS booking_id uuid;
      CREATE TABLE IF NOT EXISTS public.payment_events (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        event_type text NOT NULL,
        user_id uuid,
        payment_id text,
        status text,
        amount numeric,
        metadata jsonb DEFAULT '{}',
        created_at timestamptz DEFAULT now()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS payment_events_success_payment_once
        ON public.payment_events (payment_id)
        WHERE event_type = 'success' AND payment_id IS NOT NULL;
    `);
    await client.query(eligibilityMigration);
    await client.query(claimMigration);
    await client.query(recoveryMigration);
    await client.query(gatewayMigration);
    await client.query('CREATE TABLE IF NOT EXISTS mercadopago_accounts(user_id uuid primary key, mercadopago_user_id text, access_token text);');
    await client.query('INSERT INTO auth.users VALUES ($1), ($2) ON CONFLICT DO NOTHING', [A, B]);
  } finally {
    await client.end();
  }
}

async function connect() {
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  return client;
}

const claim = async (client, params) => (await client.query(
  'SELECT public.claim_payout_batch($1::text, $2::uuid, $3::uuid, $4::uuid[], $5::bigint[], $6::text) AS data',
  [params.claimKey, params.executionId, params.lawyerId ?? A, params.paymentIds ?? [P1, P2], params.amounts ?? [40000, 40000], params.currency ?? 'CLP'],
)).rows[0].data;

const begin = async (client, params) => (await client.query(
  'SELECT public.begin_payout_transfer($1::uuid, $2::text, $3::uuid, $4::uuid, $5::text) AS data',
  [params.executionId, params.claimKey, params.lawyerId ?? A, params.workerId, params.idempotencyKey],
)).rows[0].data;

const finalize = async (client, params) => (await client.query(
  'SELECT public.finalize_payout_claim($1::uuid, $2::text, $3::uuid, $4::text, $5::text, $6::text) AS data',
  [params.executionId, params.claimKey, params.lawyerId ?? A, params.status, params.providerReference ?? null, params.errorCode ?? null],
)).rows[0].data;

const claimKey = async (client, params = {}) => (await client.query(
  'SELECT public.build_payout_claim_key($1::uuid, $2::text, $3::uuid[], $4::bigint[]) AS key',
  [params.lawyerId ?? A, params.currency ?? 'CLP', params.paymentIds ?? [P1, P2], params.amounts ?? [40000, 40000]],
)).rows[0].key;

function barrier(count) {
  let arrived = 0;
  let release;
  const ready = new Promise(resolve => { release = resolve; });
  return async () => {
    arrived += 1;
    if (arrived === count) release();
    await Promise.race([
      ready,
      new Promise((_, reject) => setTimeout(() => reject(new Error('barrier timeout')), 10000)),
    ]);
  };
}

async function resetGatewayIndex() {
  await admin.query('ROLLBACK').catch(() => {});
  await admin.query('DROP INDEX IF EXISTS public.payments_payment_gateway_id_unique');
  await admin.query('DROP TABLE IF EXISTS public.other_payments');
  await admin.query(gatewayMigration);
}

async function expectGatewayGuardFailure() {
  let error;
  try {
    await admin.query(gatewayMigration);
  } catch (caught) {
    error = caught;
  }
  await admin.query('ROLLBACK').catch(() => {});
  expect(error).toBeDefined();
  expect(error.message).toMatch(/PAYMENTS_GATEWAY_UNIQUE_INDEX_INVALID/);
}

async function insertPayment(client, id, gatewayId, overrides = {}) {
  const row = {
    id,
    user_id: A,
    lawyer_id: A,
    amount: 50000,
    platform_fee: 10000,
    lawyer_amount: 40000,
    status: 'succeeded',
    currency: 'CLP',
    created_at: '2020-01-01',
    confirmed_at: '2020-01-01',
    confirmation_source: 'mercadopago_webhook',
    payout_eligible: true,
    payment_gateway_id: gatewayId,
    ...overrides,
  };
  await client.query(
    `INSERT INTO payments (
      id,user_id,lawyer_id,amount,platform_fee,lawyer_amount,status,currency,
      created_at,confirmed_at,confirmation_source,payout_eligible,payment_gateway_id
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
    [row.id,row.user_id,row.lawyer_id,row.amount,row.platform_fee,row.lawyer_amount,
     row.status,row.currency,row.created_at,row.confirmed_at,row.confirmation_source,
     row.payout_eligible,row.payment_gateway_id],
  );
}

suite('Payouts v3.1 real PostgreSQL concurrency', () => {
  beforeAll(async () => {
    if (!databaseUrl) databaseUrl = await startPostgres();
    await applySchema(databaseUrl);
    admin = new Client({ connectionString: databaseUrl });
    await admin.connect();
  }, 180000);

  afterAll(async () => {
    await admin?.end().catch(() => {});
    if (containerName) spawnSync('docker', ['rm', '-f', containerName], { stdio: 'ignore' });
  });

  beforeEach(async () => {
    await admin.query('TRUNCATE payments, payout_logs, mercadopago_accounts, payment_events, payout_claims, payout_claim_payments CASCADE;');
    await admin.query(
      "INSERT INTO payments (id,user_id,lawyer_id,amount,platform_fee,lawyer_amount,status,currency,created_at,confirmed_at,confirmation_source,payout_eligible,payment_gateway_id) VALUES ($1,$3,$3,50000,10000,40000,'succeeded','CLP','2020-01-01','2020-01-01','mercadopago_webhook',true,'mp_payment_1'), ($2,$3,$3,50000,10000,40000,'succeeded','CLP','2020-01-01','2020-01-01','mercadopago_webhook',true,'mp_payment_2')",
      [P1, P2, A],
    );
    await admin.query("INSERT INTO mercadopago_accounts VALUES ($1,'provider-987','fake-lawyer-token')", [A]);
  });

  it('v4 unique index rejects duplicate external ids in real PostgreSQL', async () => {
    await expect(insertPayment(admin, randomUUID(), 'mp_payment_1'))
      .rejects.toThrow(/duplicate key|unique/i);
    await expect(insertPayment(admin, randomUUID(), '  mp_payment_1  '))
      .rejects.toThrow(/duplicate key|unique/i);
    await expect(insertPayment(admin, randomUUID(), 'mp_payment_1x')).resolves.toBeUndefined();
  });

  describe('v4 gateway index guard', () => {
    beforeEach(resetGatewayIndex);
    afterEach(resetGatewayIndex);

    it('accepts the exact unique btrim index and is idempotent', async () => {
      await expect(admin.query(gatewayMigration)).resolves.toBeDefined();
      const { rows } = await admin.query(`
        SELECT x.indisunique, x.indisvalid, x.indisready, x.indislive,
               x.indnkeyatts, x.indnatts, x.indrelid = 'public.payments'::regclass AS on_payments,
               pg_get_indexdef(i.oid, 1, true) AS key_definition
        FROM pg_class i
        JOIN pg_namespace n ON n.oid = i.relnamespace
        JOIN pg_index x ON x.indexrelid = i.oid
        WHERE n.nspname = 'public' AND i.relname = 'payments_payment_gateway_id_unique'
      `);
      expect(rows[0]).toMatchObject({
        indisunique: true,
        indisvalid: true,
        indisready: true,
        indislive: true,
        indnkeyatts: 1,
        indnatts: 1,
        on_payments: true,
      });
      expect(rows[0].key_definition).toContain('btrim(payment_gateway_id)');
    });

    it('rejects a same-named non-unique index', async () => {
      await admin.query('DROP INDEX public.payments_payment_gateway_id_unique');
      await admin.query(`
        CREATE INDEX payments_payment_gateway_id_unique
          ON public.payments (btrim(payment_gateway_id))
          WHERE payment_gateway_id IS NOT NULL AND btrim(payment_gateway_id) <> ''
      `);
      await expectGatewayGuardFailure();
    });

    it('rejects a same-named index with an extra key column', async () => {
      await admin.query('DROP INDEX public.payments_payment_gateway_id_unique');
      await admin.query(`
        CREATE UNIQUE INDEX payments_payment_gateway_id_unique
          ON public.payments (btrim(payment_gateway_id), status)
          WHERE payment_gateway_id IS NOT NULL AND btrim(payment_gateway_id) <> ''
      `);
      await expectGatewayGuardFailure();
    });

    it('rejects a same-named index on another table', async () => {
      await admin.query('DROP INDEX public.payments_payment_gateway_id_unique');
      await admin.query('CREATE TABLE public.other_payments (id uuid PRIMARY KEY, payment_gateway_id text)');
      await admin.query(`
        CREATE UNIQUE INDEX payments_payment_gateway_id_unique
          ON public.other_payments (btrim(payment_gateway_id))
          WHERE payment_gateway_id IS NOT NULL AND btrim(payment_gateway_id) <> ''
      `);
      await expectGatewayGuardFailure();
    });

    it('rejects a same-named index with a weaker predicate', async () => {
      await admin.query('DROP INDEX public.payments_payment_gateway_id_unique');
      await admin.query(`
        CREATE UNIQUE INDEX payments_payment_gateway_id_unique
          ON public.payments (btrim(payment_gateway_id))
          WHERE payment_gateway_id IS NOT NULL
      `);
      await expectGatewayGuardFailure();
    });

    it('rejects an invalid index left by a failed concurrent build', async () => {
      await admin.query('DROP INDEX public.payments_payment_gateway_id_unique');
      const duplicateId = randomUUID();
      await insertPayment(admin, duplicateId, 'mp_payment_1');
      await expect(admin.query(`
        CREATE UNIQUE INDEX CONCURRENTLY payments_payment_gateway_id_unique
          ON public.payments (btrim(payment_gateway_id))
          WHERE payment_gateway_id IS NOT NULL AND btrim(payment_gateway_id) <> ''
      `)).rejects.toThrow(/duplicate key|unique/i);
      const invalid = await admin.query(`
        SELECT x.indisvalid
        FROM pg_class i JOIN pg_namespace n ON n.oid = i.relnamespace
        JOIN pg_index x ON x.indexrelid = i.oid
        WHERE n.nspname = 'public' AND i.relname = 'payments_payment_gateway_id_unique'
      `);
      expect(invalid.rows[0]?.indisvalid).toBe(false);
      await admin.query('DELETE FROM payments WHERE id = $1', [duplicateId]);
      await expectGatewayGuardFailure();
    });

    it('rejects an index that is not ready', async () => {
      await admin.query(`
        UPDATE pg_index SET indisready = false
        WHERE indexrelid = 'public.payments_payment_gateway_id_unique'::regclass
      `);
      await expectGatewayGuardFailure();
    });
  });

  it('A: two connections racing the same claim identity create one durable claim', async () => {
    const key = await claimKey(admin);
    const wait = barrier(2);
    const first = await connect();
    const second = await connect();
    try {
      const run = async (client, executionId) => {
        await client.query('BEGIN');
        try {
          await client.query('SELECT pg_sleep(0.05)');
          await wait();
          const result = await claim(client, { claimKey: key, executionId });
          await client.query('COMMIT');
          return result;
        } catch (error) {
          await client.query('ROLLBACK').catch(() => {});
          throw error;
        }
      };
      const [a, b] = await Promise.all([
        run(first, randomUUID()),
        run(second, randomUUID()),
      ]);
      expect([a.status, b.status].every(status => ['claimed', 'existing'].includes(status))).toBe(true);
      expect(new Set([a.execution_id, b.execution_id]).size).toBe(1);
      expect((await admin.query('SELECT count(*)::int AS count FROM payout_claims')).rows[0].count).toBe(1);
      expect((await admin.query('SELECT count(*)::int AS count FROM payout_claim_payments')).rows[0].count).toBe(2);
    } finally {
      await first.end();
      await second.end();
    }
  }, 30000);

  it('A2: two connections racing overlapping payment sets cannot claim the shared payment twice', async () => {
    const firstKey = await claimKey(admin, { paymentIds: [P1], amounts: [40000] });
    const secondKey = await claimKey(admin, { paymentIds: [P1, P2], amounts: [40000, 40000] });
    const wait = barrier(2);
    const first = await connect();
    const second = await connect();
    try {
      const run = async (client, params) => {
        await client.query('BEGIN');
        try {
          await client.query('SELECT pg_sleep(0.05)');
          await wait();
          const result = await claim(client, params);
          await client.query('COMMIT');
          return result;
        } catch (error) {
          await client.query('ROLLBACK').catch(() => {});
          throw error;
        }
      };
      const [a, b] = await Promise.all([
        run(first, { claimKey: firstKey, executionId: randomUUID(), paymentIds: [P1], amounts: [40000] }),
        run(second, { claimKey: secondKey, executionId: randomUUID(), paymentIds: [P1, P2], amounts: [40000, 40000] }),
      ]);
      expect([a.status, b.status].some(status => status === 'claimed')).toBe(true);
      expect([a.status, b.status].some(status => ['not_claimed', 'existing'].includes(status))).toBe(true);
      expect((await admin.query('SELECT count(*)::int AS count FROM payout_claims')).rows[0].count).toBe(1);
      expect((await admin.query('SELECT count(*)::int AS count FROM payout_claim_payments WHERE payment_id=$1', [P1])).rows[0].count).toBe(1);
    } finally {
      await first.end();
      await second.end();
    }
  }, 30000);

  it('B: concurrent begin authorizes the provider exactly once and locks the other worker', async () => {
    const key = await claimKey(admin);
    const executionId = randomUUID();
    expect((await claim(admin, { claimKey: key, executionId })).status).toBe('claimed');

    const wait = barrier(2);
    const first = await connect();
    const second = await connect();
    try {
      const run = async (client, workerId, idempotencyKey) => {
        await client.query('BEGIN');
        try {
          await client.query('SELECT pg_sleep(0.05)');
          await wait();
          const result = await begin(client, { executionId, claimKey: key, workerId, idempotencyKey });
          await client.query('COMMIT');
          return result;
        } catch (error) {
          await client.query('ROLLBACK').catch(() => {});
          throw error;
        }
      };
      const [a, b] = await Promise.all([
        run(first, randomUUID(), 'idem-worker-1'),
        run(second, randomUUID(), 'idem-worker-2'),
      ]);
      const authorizations = [a, b].filter(result => result.status === 'provider_pending');
      expect(authorizations).toHaveLength(1);
      expect([a.status, b.status].sort()).toEqual(['locked', 'provider_pending']);
      expect((await admin.query('SELECT status FROM payout_claims')).rows[0].status).toBe('provider_pending');
    } finally {
      await first.end();
      await second.end();
    }
  }, 30000);

  it('C: concurrent finalize completes once and writes exactly one payout log', async () => {
    const key = await claimKey(admin);
    const executionId = randomUUID();
    expect((await claim(admin, { claimKey: key, executionId })).status).toBe('claimed');
    expect((await begin(admin, {
      executionId,
      claimKey: key,
      workerId: randomUUID(),
      idempotencyKey: 'idem-finalize-owner',
    })).status).toBe('provider_pending');

    const wait = barrier(2);
    const first = await connect();
    const second = await connect();
    try {
      const run = async client => {
        await client.query('BEGIN');
        try {
          await client.query('SELECT pg_sleep(0.05)');
          await wait();
          const result = await finalize(client, {
            executionId,
            claimKey: key,
            status: 'completed',
            providerReference: 'transfer-concurrent',
          });
          await client.query('COMMIT');
          return result;
        } catch (error) {
          await client.query('ROLLBACK').catch(() => {});
          throw error;
        }
      };
      const [a, b] = await Promise.all([run(first), run(second)]);
      expect([a.status, b.status]).toEqual(['completed', 'completed']);
      expect((await admin.query('SELECT count(*)::int AS count FROM payout_logs')).rows[0].count).toBe(1);
      expect((await admin.query('SELECT payout_status,payout_reference FROM payments ORDER BY id')).rows).toEqual([
        { payout_status: 'completed', payout_reference: 'transfer-concurrent' },
        { payout_status: 'completed', payout_reference: 'transfer-concurrent' },
      ]);
      expect((await admin.query('SELECT status,provider_reference FROM payout_claims')).rows[0]).toMatchObject({
        status: 'completed',
        provider_reference: 'transfer-concurrent',
      });
    } finally {
      await first.end();
      await second.end();
    }
  }, 30000);
});
