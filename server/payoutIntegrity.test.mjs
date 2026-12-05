// @vitest-environment node
import { beforeAll, beforeEach, afterAll, describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';
import vm from 'node:vm';
import ts from 'typescript';
import { PGlite } from '@electric-sql/pglite';

const A = '00000000-0000-4000-a000-000000000001';
const B = '00000000-0000-4000-a000-000000000002';
const P1 = '00000000-0000-4000-a000-000000000011';
const P2 = '00000000-0000-4000-a000-000000000012';
const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const source = read('supabase/functions/process-weekly-payouts/index.ts');
const eligibilityMigration = read('supabase/migrations/20261125120000_phase2f_payout_eligibility.sql');
const claimMigration = read('supabase/migrations/20261130120000_payout_claim_transactional.sql');
const recoveryMigration = read('supabase/migrations/20261201120000_payout_claim_recovery_exclusivity.sql');
const gatewayMigration = read('supabase/migrations/20261202120000_payout_gateway_uniqueness_and_immutability.sql');
const guardSql = eligibilityMigration.match(/ALTER TABLE public\.payments\s+ADD CONSTRAINT payments_payout_eligible_guard[\s\S]*?NOT VALID;/)?.[0];
if (!guardSql) throw new Error('Phase 2F payout eligibility guard SQL not found');
const ast = ts.createSourceFile('edge.ts', source, ts.ScriptTarget.Latest, true);
// Evaluate the actual Edge module, replacing only remote imports/runtime dependencies.
const executable = ts.transpileModule(ast.statements.filter(s => !ts.isImportDeclaration(s)).map(s => s.getText(ast)).join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
let pg;
beforeAll(async () => {
  pg = new PGlite();
  await pg.exec('CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN;');
  await pg.exec('CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid primary key); CREATE TABLE public.services(id uuid primary key);');
  await pg.exec(`
    CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
      SELECT COALESCE(NULLIF(current_setting('test.role', true), ''), 'service_role')
    $$;
    CREATE FUNCTION public.security_platform_admin() RETURNS boolean LANGUAGE sql STABLE AS $$
      SELECT false
    $$;
  `);
  const payments = read('supabase/migrations/20240927020000_create_payments_tables.sql').match(/CREATE TABLE[\s\S]*?\n\);/)[0];
  const extensions = read('supabase/migrations/20241125150000_platform_settings_and_payouts.sql');
  await pg.exec(payments.replaceAll('uuid_generate_v4()', 'gen_random_uuid()'));
  await pg.exec(extensions.match(/ALTER TABLE public.payments[\s\S]*?;/)[0]);
  await pg.exec(extensions.match(/CREATE TABLE IF NOT EXISTS public.payout_logs[\s\S]*?\n\);/)[0].replaceAll('uuid_generate_v4()', 'gen_random_uuid()'));
  await pg.exec(`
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
      status text,
      amount numeric,
      metadata jsonb DEFAULT '{}',
      created_at timestamptz DEFAULT now()
    );
    CREATE UNIQUE INDEX payment_events_success_payment_once
      ON public.payment_events (payment_id)
      WHERE event_type = 'success' AND payment_id IS NOT NULL;
  `);
  await pg.exec(eligibilityMigration);
  await pg.exec(claimMigration);
  await pg.exec(recoveryMigration);
  await pg.exec(gatewayMigration);
  // Account fixture follows the existing save-account contract; not a production schema assertion.
  await pg.exec('CREATE TABLE mercadopago_accounts(user_id uuid primary key, mercadopago_user_id text, access_token text);');
  await pg.query('INSERT INTO auth.users VALUES ($1), ($2)', [A, B]);
}, 60000);
afterAll(async () => { await pg?.close(); });
beforeEach(async () => {
  await pg.exec('TRUNCATE payments, payout_logs, mercadopago_accounts, payment_events, payout_claims, payout_claim_payments CASCADE;');
  await pg.query("INSERT INTO payments (id,user_id,lawyer_id,amount,platform_fee,lawyer_amount,status,currency,created_at,confirmed_at,confirmation_source,payout_eligible,payment_gateway_id) VALUES ($1,$3,$3,50000,10000,40000,'succeeded','CLP','2020-01-01','2020-01-01','mercadopago_webhook',true,'mp_payment_1'), ($2,$3,$3,50000,10000,40000,'succeeded','CLP','2020-01-01','2020-01-01','mercadopago_webhook',true,'mp_payment_2')", [P1,P2,A]);
  await pg.query("INSERT INTO mercadopago_accounts VALUES ($1,'provider-987','fake-lawyer-token')", [A]);
});

async function withoutGuard(run) {
  await pg.exec('ALTER TABLE public.payments DROP CONSTRAINT IF EXISTS payments_payout_eligible_guard');
  try {
    await run();
  } finally {
    await pg.exec(guardSql);
  }
}

// Execute each fluent Supabase operation as parameterized PostgreSQL SQL.
function setup(options = {}) {
  const statements = [];
  const rpcCalls = [];
  let beginCalls = 0;
  const supabase = { from(table) {
    let action = 'select', value, projection = '*', returning = false, single = false, predicates = [];
    const q = {
      select(columns = '*') { projection = columns; returning = true; return q; },
      eq(key, value) { predicates.push([key, '=', value]); return q; },
      neq(key, value) { predicates.push([key, '<>', value]); return q; },
      is(key, value) { predicates.push([key, 'IS', value]); return q; },
      not(key, op, value) { predicates.push([key, 'NOT', { op, value }]); return q; },
      lt(key, value) { predicates.push([key, '<', value]); return q; },
      in(key, values) { predicates.push([key, 'IN', values]); return q; },
      update(payload) { action = 'update'; value = payload; return q; },
      insert(payload) { action = 'insert'; value = payload; return q; },
      single() { single = true; return q; },
      then(resolve, reject) {
        return (async () => {
          const params = [];
          const param = v => { params.push(v); return `$${params.length}`; };
          const fields = Object.keys(value || {});
          let sql = action === 'select' ? `SELECT ${projection} FROM ${table}` : action === 'update' ? `UPDATE ${table} SET ${fields.map(k => `${k}=${param(value[k])}`).join(',')}` : `INSERT INTO ${table} (${fields.join(',')}) VALUES (${fields.map(k => param(value[k])).join(',')})`;
          if (predicates.length) sql += ' WHERE ' + predicates.map(([k,op,v]) => {
            if (op === 'IN') return `${k} IN (${v.map(param).join(',')})`;
            if (op === 'IS') return `${k} IS ${v === null ? 'NULL' : param(v)}`;
            if (op === 'NOT') {
              if (v.op === 'is' && v.value === null) return `${k} IS NOT NULL`;
              if (v.op === 'is') return `${k} IS NOT ${param(v.value)}`;
              return `NOT (${k} ${v.op} ${param(v.value)})`;
            }
            return `${k} ${op} ${param(v)}`;
          }).join(' AND ');
          if (action !== 'select' && returning) sql += ` RETURNING ${projection}`;
          statements.push(sql);
          try {
            const { rows } = await pg.query(sql, params);
            return { data: single ? rows[0] || null : rows, error: single && !rows.length ? { message: 'not found' } : null };
          } catch (error) { return { data: null, error }; }
        })().then(resolve, reject);
      },
    };
    return q;
  },
  async rpc(name, params = {}) {
    rpcCalls.push({ name, params });
    if (name === 'recover_payout_claims') {
      if (options.failRecovery) return { data: null, error: { message: 'injected recovery failure' } };
      const { rows } = await pg.query(
        'SELECT public.recover_payout_claims($1::uuid) AS data',
        [params.p_worker_id],
      );
      return { data: rows[0]?.data ?? null, error: null };
    }
    if (name === 'claim_payout_batch') {
      if (options.failClaim) return { data: null, error: { message: typeof options.failClaim === 'string' ? options.failClaim : 'injected claim failure' } };
      const { rows } = await pg.query(
        'SELECT public.claim_payout_batch($1::text, $2::uuid, $3::uuid, $4::uuid[], $5::bigint[], $6::text) AS data',
        [params.p_claim_key, params.p_execution_id, params.p_lawyer_id, params.p_payment_ids, params.p_payment_amounts, params.p_currency],
      );
      let data = rows[0]?.data ?? null;
      if (options.corruptClaim && data?.payments) data = { ...data, payments: options.corruptClaim(data.payments) };
      if (options.loseClaimResponse) return { data: null, error: { message: 'injected lost claim response' } };
      return { data, error: null };
    }
    if (name === 'begin_payout_transfer') {
      if (options.failBegin) return { data: null, error: { message: 'injected begin failure' } };
      const { rows } = await pg.query(
        'SELECT public.begin_payout_transfer($1::uuid, $2::text, $3::uuid, $4::uuid, $5::text) AS data',
        [params.p_execution_id, params.p_claim_key, params.p_lawyer_id, params.p_worker_id, params.p_idempotency_key],
      );
      beginCalls += 1;
      if (options.loseBeginResponse && beginCalls === 1) return { data: null, error: { message: 'injected lost begin response' } };
      return { data: rows[0]?.data ?? null, error: null };
    }
    if (name === 'finalize_payout_claim') {
      if (options.failCompletion && params.p_status === 'completed') return { data: null, error: { message: 'injected completion failure' } };
      if (options.throwCompletion && params.p_status === 'completed') throw Error('injected transport failure');
      if (options.failLog && params.p_status !== 'failed') return { data: null, error: { message: 'injected log failure' } };
      if (options.failReconciliation && params.p_status === 'reconciliation_required') return { data: null, error: { message: 'injected reconciliation failure' } };
      if (options.failFinalize) return { data: null, error: { message: 'injected finalize failure' } };
      const { rows } = await pg.query(
        'SELECT public.finalize_payout_claim($1::uuid, $2::text, $3::uuid, $4::text, $5::text, $6::text) AS data',
        [params.p_execution_id, params.p_claim_key, params.p_lawyer_id, params.p_status, params.p_provider_reference, params.p_error_code],
      );
      if (options.loseFinalizeCompletedResponse && params.p_status === 'completed') {
        return { data: null, error: { message: 'injected lost finalize response' } };
      }
      return { data: rows[0]?.data ?? null, error: null };
    }
    return { data: null, error: { message: `unexpected rpc ${name}` } };
  } };
  let handler;
  const logs = [];
  const errors = [];
  const provider = vi.fn(async (_url, request) => {
    if (options.networkFailure) throw Error('network unavailable');
    if (options.timeout) {
      return await new Promise((_, reject) => {
        request.signal.addEventListener('abort', () => reject(Error('aborted')));
      });
    }
    if (options.bodyTimeout) {
      return {
        ok: true,
        status: 200,
        json: () => new Promise((_, reject) => {
          request.signal.addEventListener('abort', () => reject(Error('aborted')));
        }),
      };
    }
    if (options.parseFailure) return { ok: true, status: 200, json: async () => { throw Error('invalid json'); } };
    return {
      ok: !options.providerFailure && !options.providerRejected,
      status: options.providerRejected ? 400 : options.providerFailure ? 503 : 200,
      json: async () => options.receipt ?? { id: 'transfer-1', status: 'completed' },
    };
  });
  const env = {
    PAYOUT_CRON_SECRET: 'fake-cron',
    MERCADOPAGO_ACCESS_TOKEN: 'fake-platform',
    ...options.env,
  };
  const envGet = key => {
    if (options.envGetThrows) {
      const error = Error(options.envGetThrows);
      errors.push(error.message);
      throw error;
    }
    return env[key];
  };
  const capture = (...args) => logs.push(args.map(value => String(value)).join(' '));
  const cryptoImpl = options.digestThrows
    ? { subtle: { digest: async () => {
        const error = Error(options.digestThrows);
        errors.push(error.message);
        throw error;
      } } }
    : (globalThis.crypto ?? webcrypto);
  const createClient = vi.fn(() => {
    if (options.stopAfterAuth) throw Error(options.stopAfterAuth);
    return supabase;
  });
  const context = {
    createClient,
    serve: fn => { handler = fn; },
    Deno: { env: { get: envGet } },
    fetch: provider,
    Response,
    Date,
    TextEncoder,
    crypto: cryptoImpl,
    AbortController,
    setTimeout,
    clearTimeout,
    console: { log: capture, warn: capture, error: capture },
  };
  vm.createContext(context); vm.runInContext(executable, context);
  const group = () => ({ lawyerId: A, totalAmount: 80000, currency: 'CLP', paymentIds: [P1,P2], paymentAmounts: [40000,40000] });
  return {
    statements,
    rpcCalls,
    provider,
    createClient,
    logs,
    errors,
    run: () => context.processPayout(supabase, group(), crypto.randomUUID()),
    handler: (headers = { 'x-cron-secret': 'fake-cron' }, body = {}, method = 'POST') => handler({ method, headers: new Headers(headers), json: async () => body }),
    amounts: () => provider.mock.calls.map(([,request]) => JSON.parse(request.body)),
    group,
  };
}
const states = async () => (await pg.query('SELECT id,payout_status FROM payments ORDER BY id')).rows;
const payoutStates = async () => (await pg.query('SELECT id,payout_status,payout_error,payout_reference FROM payments ORDER BY id')).rows;
const logs = async () => (await pg.query('SELECT * FROM payout_logs')).rows;
const claimKey = async (lawyerId = A, currency = 'CLP', paymentIds = [P1,P2], amounts = [40000,40000]) => (
  await pg.query(
    'SELECT public.build_payout_claim_key($1::uuid, $2::text, $3::uuid[], $4::bigint[]) AS key',
    [lawyerId, currency, paymentIds, amounts],
  )
).rows[0].key;
const claimRpc = async (params) => (await pg.query(
  'SELECT public.claim_payout_batch($1::text, $2::uuid, $3::uuid, $4::uuid[], $5::bigint[], $6::text) AS data',
  [params.claimKey, params.executionId, params.lawyerId ?? A, params.paymentIds ?? [P1,P2], params.amounts ?? [40000,40000], params.currency ?? 'CLP'],
)).rows[0].data;
const beginRpc = async (params) => (await pg.query(
  'SELECT public.begin_payout_transfer($1::uuid, $2::text, $3::uuid, $4::uuid, $5::text) AS data',
  [params.executionId, params.claimKey, params.lawyerId ?? A, params.workerId, params.idempotencyKey ?? 'idem-1'],
)).rows[0].data;
const finalizeRpc = async (params) => (await pg.query(
  'SELECT public.finalize_payout_claim($1::uuid, $2::text, $3::uuid, $4::text, $5::text, $6::text) AS data',
  [params.executionId, params.claimKey, params.lawyerId ?? A, params.status, params.providerReference ?? null, params.errorCode ?? null],
)).rows[0].data;
const recoverRpc = async (workerId = crypto.randomUUID()) => (await pg.query(
  'SELECT public.recover_payout_claims($1::uuid) AS data',
  [workerId],
)).rows[0].data;

describe('Actual Edge payouts + versioned PostgreSQL payment/log schema', () => {
  it('C9: scheduled handler reads canonical schema, ignores public amount/ID inputs, resolves linked provider destination', async () => {
    const s = setup(); const res = await s.handler(undefined, { lawyer_id: B, paymentIds: ['injected'], amount: 99999999 });
    expect(res.status).toBe(200); expect((await res.json()).processed[0].status).toBe('completed');
    expect(s.createClient).toHaveBeenCalledTimes(1);
    expect(s.amounts()[0]).toMatchObject({ amount: 80000, user_id: 'provider-987', currency_id: 'CLP' });
    expect(s.amounts()[0].metadata.payment_ids.sort()).toEqual([P1,P2]);
    expect(s.statements[0]).toContain('SELECT id, lawyer_id, lawyer_amount, currency, created_at FROM payments');
  });
  it('Phase 2F eligibility filters remain in initial selection and transactional claim', async () => {
    const s = setup(); await s.handler();
    const select = s.statements.find(stmt => stmt.startsWith('SELECT id, lawyer_id, lawyer_amount, currency, created_at FROM payments'));
    const claim = recoveryMigration;
    expect(s.rpcCalls.map(call => call.name)).toEqual([
      'recover_payout_claims',
      'claim_payout_batch',
      'begin_payout_transfer',
      'finalize_payout_claim',
    ]);
    expect(select).toContain('payout_claim_id IS NULL');
    for (const sql of [select, claim]) {
      expect(sql).toBeDefined();
      expect(sql).toContain('payout_eligible');
      expect(sql).toContain('confirmation_source');
      expect(sql).toContain('confirmed_at IS NOT NULL');
      expect(sql).toContain('payment_gateway_id IS NOT NULL');
      expect(sql).toContain('payment_gateway_id <> ');
      expect(sql).toContain('currency = ');
    }
  });
  it('never transfers succeeded/pending CLP rows without full confirmation evidence', async () => {
    await pg.exec("UPDATE payments SET payout_eligible=false, confirmed_at=null, confirmation_source=null");
    const s = setup();
    expect((await s.run()).status).toBe('skipped');
    expect(s.provider).not.toHaveBeenCalled();
    expect(await states()).toEqual([{ id: P1, payout_status: 'pending' }, { id: P2, payout_status: 'pending' }]);
  });
  it('non-eligible payment is not claimed', async () => {
    await pg.exec('UPDATE payments SET payout_eligible=false');
    const s = setup();
    expect((await s.run()).status).toBe('skipped');
    expect(s.provider).not.toHaveBeenCalled();
    expect(await states()).toEqual([{ id: P1, payout_status: 'pending' }, { id: P2, payout_status: 'pending' }]);
  });
  it('unconfirmed payment is not claimed even if payout_eligible is true', async () => {
    await withoutGuard(async () => {
      await pg.exec('UPDATE payments SET confirmed_at=null, confirmation_source=null');
      const s = setup();
      expect((await s.run()).status).toBe('skipped');
      expect(s.provider).not.toHaveBeenCalled();
      expect(await states()).toEqual([{ id: P1, payout_status: 'pending' }, { id: P2, payout_status: 'pending' }]);
    });
  });
  it('non-CLP payment is not claimed', async () => {
    await withoutGuard(async () => {
      await pg.exec("UPDATE payments SET currency='USD'");
      const s = setup();
      expect((await s.run()).status).toBe('skipped');
      expect(s.provider).not.toHaveBeenCalled();
      expect((await states()).every(r => r.payout_status !== 'completed')).toBe(true);
    });
  });
  it('INV-2 full claim transfers 80k and logs 80k', async () => {
    const s = setup(); expect((await s.run()).status).toBe('completed');
    expect(s.amounts()[0].amount).toBe(80000); expect((await logs())[0]).toMatchObject({ total_amount: 80000, payment_ids: [P1,P2] });
  });
  it('C10 / INV-2,3,5 partial batch transfers and logs exactly 40k; other worker untouched', async () => {
    await pg.query("UPDATE payments SET payout_status='processing' WHERE id=$1", [P2]);
    const s = setup(); await s.handler();
    expect(s.amounts()[0]).toMatchObject({ amount: 40000, metadata: { payment_ids: [P1] } });
    expect((await logs())[0]).toMatchObject({ total_amount: 40000, payment_ids: [P1] });
    expect(await states()).toEqual([{ id: P1, payout_status: 'completed' }, { id: P2, payout_status: 'processing' }]);
  });
  it('INV-4 zero claim sends nothing and writes no success log', async () => {
    await pg.exec("UPDATE payments SET payout_status='processing'");
    const s = setup(); expect((await s.run()).status).toBe('skipped'); expect(s.provider).not.toHaveBeenCalled(); expect(await logs()).toEqual([]);
  });
  it('INV-1 concurrent executions use conditional PostgreSQL claims: each payment transferred once', async () => {
    const a = setup(), b = setup();
    const results = await Promise.all([a.run(), b.run()]);
    expect(results.every(r => r.status === 'completed' || r.status === 'skipped')).toBe(true);
    const transfers = [...a.amounts(), ...b.amounts()];
    expect(transfers).toHaveLength(1); expect(transfers[0].amount).toBe(80000);
    expect(new Set(transfers.flatMap(t => t.metadata.payment_ids)).size).toBe(2);
  });
  it('mixed lawyer guard rejects inconsistent returned rows', async () => {
    const s = setup({ corruptClaim: rows => rows.map((r,i) => ({...r, lawyer_id: i ? B : A})) });
    expect((await s.run()).status).toBe('failed'); expect(s.provider).not.toHaveBeenCalled();
    expect((await states()).every(r => r.payout_status !== 'completed')).toBe(true);
  });
  for (const amount of [null, 0, -1, NaN, 1.5, '40000', Infinity]) it(`invalid amount ${amount} cannot complete`, async () => {
    const s = setup({ corruptClaim: rows => rows.map(r => ({...r, lawyer_amount: amount})) });
    expect((await s.run()).status).toBe('failed'); expect(s.provider).not.toHaveBeenCalled();
    expect((await states()).every(r => r.payout_status === 'error')).toBe(true);
  });
  it('total exceeding payout_logs INTEGER range never reaches provider', async () => {
    const s = setup({ corruptClaim: rows => rows.map(r => ({...r, lawyer_amount: 2147483647})) });
    expect((await s.run()).status).toBe('failed'); expect(s.provider).not.toHaveBeenCalled();
  });
  it('uses a deterministic payout reference and stores only sanitized provider metadata', async () => {
    const s = setup(); await s.run();
    const body = s.amounts()[0];
    expect(body.external_reference).toMatch(/^PAYOUT-[0-9a-f]{64}$/);
    const row = (await logs())[0];
    expect(row.reference).toBe('transfer-1');
    expect(row.metadata).toMatchObject({
      provider: 'mercadopago',
      provider_reference: 'transfer-1',
      idempotency_key: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(row.metadata).not.toHaveProperty('status');
    expect(row.metadata).not.toHaveProperty('amount');
    expect((await payoutStates()).every(r => r.payout_reference === 'transfer-1')).toBe(true);
  });
  for (const options of [{providerFailure:true}, {networkFailure:true}, {parseFailure:true}, {receipt:{id:'pending-transfer',status:'pending'}}, {receipt:{id:'id-only'}}, {receipt:{}}]) it(`ambiguous provider result ${JSON.stringify(options)} never retries automatically`, async () => {
    const s = setup(options); const first = await s.run();
    expect(first.status).toBe('reconciliation_required');
    expect(first.reason).toBe('PROVIDER_RESULT_AMBIGUOUS');
    const rows = await payoutStates();
    expect(rows.every(r => r.payout_status === 'processing' && r.payout_error === 'PROVIDER_RESULT_AMBIGUOUS')).toBe(true);
    const logRows = await logs();
    expect(logRows[0]).toMatchObject({ status: 'reconciliation_required', error: 'PROVIDER_RESULT_AMBIGUOUS' });
    expect(logRows[0].metadata.idempotency_key).toMatch(/^[0-9a-f]{64}$/);
    await s.run(); expect(s.provider).toHaveBeenCalledTimes(1);
  });
  it('timeout after sending is ambiguous and never retries automatically', async () => {
    const s = setup({ timeout: true, env: { PAYOUT_REQUEST_TIMEOUT_MS: '10' } });
    const first = await s.run();
    expect(first.status).toBe('reconciliation_required');
    expect(first.reason).toBe('PROVIDER_RESULT_AMBIGUOUS');
    expect((await payoutStates()).every(r => r.payout_status === 'processing')).toBe(true);
    await s.run(); expect(s.provider).toHaveBeenCalledTimes(1);
  });
  it('timeout while reading the response body is ambiguous and never retries', async () => {
    const s = setup({ bodyTimeout: true, env: { PAYOUT_REQUEST_TIMEOUT_MS: '10' } });
    const first = await s.run();
    expect(first.status).toBe('reconciliation_required');
    expect(first.reason).toBe('PROVIDER_RESULT_AMBIGUOUS');
    expect((await payoutStates()).every(r => r.payout_status === 'processing' && r.payout_error === 'PROVIDER_RESULT_AMBIGUOUS')).toBe(true);
    expect((await logs())[0]).toMatchObject({ status: 'reconciliation_required', error: 'PROVIDER_RESULT_AMBIGUOUS' });
    await s.run(); expect(s.provider).toHaveBeenCalledTimes(1);
  });
  it('definitive provider rejection marks failed without retry', async () => {
    const s = setup({ providerRejected: true });
    const first = await s.run();
    expect(first.status).toBe('failed'); expect(first.reason).toBe('PROVIDER_REJECTED');
    expect((await payoutStates()).every(r => r.payout_status === 'error' && r.payout_error === 'PROVIDER_REJECTED')).toBe(true);
    expect((await logs())[0]).toMatchObject({ status: 'failed', error: 'PROVIDER_REJECTED' });
    await s.run(); expect(s.provider).toHaveBeenCalledTimes(1);
  });
  it('2xx rejected response keeps the provider reference for reconciliation', async () => {
    const s = setup({ receipt: { id: 'rejected-transfer-9', status: 'rejected' } });
    const first = await s.run();
    expect(first.status).toBe('failed');
    expect(first.reason).toBe('PROVIDER_REJECTED');
    expect(first.reference).toBe('rejected-transfer-9');
    expect((await payoutStates()).every(r => r.payout_status === 'error' && r.payout_reference === 'rejected-transfer-9')).toBe(true);
    expect((await logs())[0]).toMatchObject({ status: 'failed', error: 'PROVIDER_REJECTED', reference: 'rejected-transfer-9' });
    expect(s.provider).toHaveBeenCalledTimes(1);
  });
  for (const options of [{failCompletion:true}, {throwCompletion:true}, {failLog:true}]) it(`INV-7 confirmed transfer + local failure: ${JSON.stringify(options)}`, async () => {
    const s = setup(options); const first = await s.run();
    expect(first.status).toBe('reconciliation_required');
    expect(JSON.stringify(first)).not.toContain('injected');
    const rows = await payoutStates();
    if (options.failLog) {
      expect(rows.every(r => r.payout_status === 'processing')).toBe(true);
      expect(await logs()).toEqual([]);
      expect(first.reason).toBe('LOCAL_COMPLETION_FAILED');
    } else {
      expect(rows.every(r => r.payout_status === 'processing' && r.payout_error === 'LOCAL_COMPLETION_FAILED')).toBe(true);
      expect((await logs())[0]).toMatchObject({ status: 'reconciliation_required', error: 'LOCAL_COMPLETION_FAILED' });
    }
    await s.run(); expect(s.provider).toHaveBeenCalledTimes(1);
  });
  it('losing the finalize response after provider success does not resend or downgrade', async () => {
    const s = setup({ loseFinalizeCompletedResponse: true }); const first = await s.run();
    expect(first.status).toBe('completed');
    expect(s.provider).toHaveBeenCalledTimes(1);
    expect((await payoutStates()).every(r => r.payout_status === 'completed' && r.payout_reference === 'transfer-1')).toBe(true);
    expect((await logs())[0]).toMatchObject({ status: 'completed', reference: 'transfer-1' });
  });
  it('losing the claim response leaves a durable claim that the next run recovers and completes once', async () => {
    const s = setup({ loseClaimResponse: true });
    await expect(s.run()).rejects.toThrow('claim failed');
    expect(s.provider).not.toHaveBeenCalled();
    expect((await payoutStates()).every(r => r.payout_status === 'processing')).toBe(true);
    expect((await pg.query('SELECT status FROM payout_claims')).rows).toEqual([{ status: 'claimed' }]);

    const next = setup();
    const res = await next.handler();
    expect(res.status).toBe(200);
    expect((await res.json()).processed[0].status).toBe('completed');
    expect(next.provider).toHaveBeenCalledTimes(1);
    expect((await payoutStates()).every(r => r.payout_status === 'completed')).toBe(true);
    expect((await pg.query('SELECT status FROM payout_claims')).rows).toEqual([{ status: 'completed' }]);
  });
  it('a completed claim is not transferred again on a later run', async () => {
    const first = setup();
    expect((await first.run()).status).toBe('completed');
    expect(first.provider).toHaveBeenCalledTimes(1);

    const second = setup();
    const res = await second.handler();
    expect(res.status).toBe(200);
    expect((await res.json()).processed).toEqual([]);
    expect(second.provider).not.toHaveBeenCalled();
    expect(second.rpcCalls.map(call => call.name)).toEqual(['recover_payout_claims']);
  });
  it('a stale provider_pending claim recovered by the Edge is reconciled without a transfer', async () => {
    const key = await claimKey();
    const executionId = crypto.randomUUID();
    await claimRpc({ claimKey: key, executionId });
    await beginRpc({ executionId, claimKey: key, workerId: crypto.randomUUID() });
    await pg.query(
      "UPDATE payout_claims SET provider_pending_at = now() - interval '10 minutes' WHERE execution_id=$1",
      [executionId],
    );

    const s = setup();
    const res = await s.handler();
    expect(res.status).toBe(200);
    expect((await res.json()).processed).toEqual([
      { lawyerId: A, status: 'reconciliation_required', reason: 'PROVIDER_PENDING_STALE' },
    ]);
    expect(s.provider).not.toHaveBeenCalled();
    expect((await payoutStates()).every(row => row.payout_status === 'processing' && row.payout_error === 'PROVIDER_PENDING_STALE')).toBe(true);
    expect((await pg.query('SELECT status, error_code FROM payout_claims')).rows).toEqual([
      { status: 'reconciliation_required', error_code: 'PROVIDER_PENDING_STALE' },
    ]);
  });
  it('same claim identity is idempotent across execution ids', async () => {
    const key = await claimKey();
    const firstExecution = crypto.randomUUID();
    const secondExecution = crypto.randomUUID();
    const first = await claimRpc({ claimKey: key, executionId: firstExecution });
    const second = await claimRpc({ claimKey: key, executionId: secondExecution });

    expect(first.status).toBe('claimed');
    expect(second).toMatchObject({ status: 'claimed', execution_id: firstExecution });
    expect((await pg.query('SELECT count(*)::int AS count FROM payout_claims')).rows[0].count).toBe(1);
    expect((await pg.query('SELECT count(*)::int AS count FROM payout_claim_payments')).rows[0].count).toBe(2);
  });

  it('same claim key with different parameters and reused execution id are rejected', async () => {
    const key = await claimKey();
    const executionId = crypto.randomUUID();
    const mismatch = await claimRpc({
      claimKey: key,
      executionId,
      amounts: [40000, 1],
    });
    expect(mismatch).toMatchObject({ status: 'not_claimed', reason: 'CLAIM_KEY_MISMATCH' });

    expect((await claimRpc({ claimKey: key, executionId })).status).toBe('claimed');
    const otherKey = await claimKey(A, 'CLP', [P1], [40000]);
    const conflict = await claimRpc({
      claimKey: otherKey,
      executionId,
      paymentIds: [P1],
      amounts: [40000],
    });
    expect(conflict).toMatchObject({ status: 'not_claimed', reason: 'EXECUTION_ID_CONFLICT' });
    expect((await pg.query('SELECT count(*)::int AS count FROM payout_claims')).rows[0].count).toBe(1);
  });

  it('database uniqueness rejects a second claim that overlaps a claimed payment', async () => {
    const firstKey = await claimKey(A, 'CLP', [P1], [40000]);
    expect((await claimRpc({
      claimKey: firstKey,
      executionId: crypto.randomUUID(),
      paymentIds: [P1],
      amounts: [40000],
    })).status).toBe('claimed');

    const secondKey = await claimKey();
    const second = await claimRpc({
      claimKey: secondKey,
      executionId: crypto.randomUUID(),
    });
    expect(second).toMatchObject({ status: 'not_claimed', reason: 'PAYMENTS_NOT_CLAIMABLE' });
    expect(await states()).toEqual([
      { id: P1, payout_status: 'processing' },
      { id: P2, payout_status: 'pending' },
    ]);
    expect((await pg.query('SELECT count(*)::int AS count FROM payout_claims')).rows[0].count).toBe(1);
    expect((await pg.query('SELECT count(*)::int AS count FROM payout_claim_payments')).rows[0].count).toBe(1);
  });

  it('a claimed payment cannot be reset to pending or unlinked', async () => {
    const key = await claimKey();
    await claimRpc({ claimKey: key, executionId: crypto.randomUUID() });

    await expect(pg.query("UPDATE payments SET payout_status='pending' WHERE id=$1", [P1]))
      .rejects.toThrow(/PAYOUT_CLAIM_PAYMENT_CANNOT_RETURN_TO_PENDING/);
    await expect(pg.query('UPDATE payments SET payout_claim_id=NULL WHERE id=$1', [P1]))
      .rejects.toThrow(/PAYOUT_CLAIM_PAYMENT_ASSOCIATION_IMMUTABLE/);
    expect((await states()).every(row => row.payout_status === 'processing')).toBe(true);
  });

  it('losing the begin response retries ownership without a second transfer', async () => {
    const s = setup({ loseBeginResponse: true });
    const result = await s.run();

    expect(result.status).toBe('completed');
    expect(s.provider).toHaveBeenCalledTimes(1);
    expect(s.rpcCalls.filter(call => call.name === 'begin_payout_transfer')).toHaveLength(2);
    expect((await payoutStates()).every(row => row.payout_status === 'completed')).toBe(true);
    expect((await pg.query('SELECT status FROM payout_claims')).rows).toEqual([{ status: 'completed' }]);
  });

  it('repeating begin returns ownership only to the same worker and locks others', async () => {
    const key = await claimKey();
    const executionId = crypto.randomUUID();
    const workerOne = crypto.randomUUID();
    const workerTwo = crypto.randomUUID();
    await claimRpc({ claimKey: key, executionId });

    const first = await beginRpc({ executionId, claimKey: key, workerId: workerOne });
    const sameWorker = await beginRpc({ executionId, claimKey: key, workerId: workerOne });
    const otherWorker = await beginRpc({ executionId, claimKey: key, workerId: workerTwo });

    expect(first).toMatchObject({ status: 'provider_pending', owned_by_caller: true });
    expect(sameWorker).toMatchObject({ status: 'already_pending', owned_by_caller: true });
    expect(otherWorker).toMatchObject({ status: 'locked', owned_by_caller: false });
    expect((await pg.query('SELECT status FROM payout_claims')).rows).toEqual([{ status: 'provider_pending' }]);
  });

  it('finalize rejects a caller that does not own the claim identity', async () => {
    const key = await claimKey();
    const executionId = crypto.randomUUID();
    await claimRpc({ claimKey: key, executionId });
    await beginRpc({ executionId, claimKey: key, workerId: crypto.randomUUID() });

    const wrongLawyer = await finalizeRpc({
      executionId,
      claimKey: key,
      lawyerId: B,
      status: 'completed',
      providerReference: 'transfer-owned',
    });
    const wrongKey = await finalizeRpc({
      executionId,
      claimKey: `${key}-wrong`,
      status: 'completed',
      providerReference: 'transfer-owned',
    });

    expect(wrongLawyer).toMatchObject({ status: 'not_authorized', reason: 'CLAIM_OWNERSHIP_MISMATCH' });
    expect(wrongKey).toMatchObject({ status: 'not_authorized', reason: 'CLAIM_OWNERSHIP_MISMATCH' });
    expect((await payoutStates()).every(row => row.payout_status === 'processing')).toBe(true);
    expect((await pg.query('SELECT status FROM payout_claims')).rows).toEqual([{ status: 'provider_pending' }]);
  });

  it('finalize rejects completed without a provider reference', async () => {
    const key = await claimKey();
    const executionId = crypto.randomUUID();
    await claimRpc({ claimKey: key, executionId });
    await beginRpc({ executionId, claimKey: key, workerId: crypto.randomUUID() });

    for (const providerReference of [null, '', '   ']) {
      const result = await finalizeRpc({
        executionId,
        claimKey: key,
        status: 'completed',
        providerReference,
      });
      expect(result).toMatchObject({ status: 'not_finalized', reason: 'MISSING_PROVIDER_REFERENCE' });
    }

    expect((await payoutStates()).every(row => row.payout_status === 'processing')).toBe(true);
    expect((await pg.query('SELECT status FROM payout_claims')).rows).toEqual([{ status: 'provider_pending' }]);
  });

  it('finalize rejects a NULL status instead of defaulting to failed', async () => {
    const key = await claimKey();
    const executionId = crypto.randomUUID();
    await claimRpc({ claimKey: key, executionId });
    await beginRpc({ executionId, claimKey: key, workerId: crypto.randomUUID() });

    const result = await finalizeRpc({
      executionId,
      claimKey: key,
      status: null,
      providerReference: 'transfer-1',
    });

    expect(result).toMatchObject({ status: 'not_finalized', reason: 'INVALID_FINAL_STATUS' });
    expect((await payoutStates()).every(row => row.payout_status === 'processing')).toBe(true);
    expect((await pg.query('SELECT status FROM payout_claims')).rows).toEqual([{ status: 'provider_pending' }]);
  });

  it('finalize rolls back when fewer payments than the bridge are updated', async () => {
    const key = await claimKey();
    const executionId = crypto.randomUUID();
    await claimRpc({ claimKey: key, executionId });
    await beginRpc({ executionId, claimKey: key, workerId: crypto.randomUUID() });
    await pg.query("UPDATE payments SET payout_status='completed', payout_date=now(), payout_reference='manual' WHERE id=$1", [P1]);

    await expect(finalizeRpc({
      executionId,
      claimKey: key,
      status: 'completed',
      providerReference: 'transfer-partial',
    })).rejects.toThrow(/PAYOUT_CLAIM_COUNT_MISMATCH/);

    expect(await states()).toEqual([
      { id: P1, payout_status: 'completed' },
      { id: P2, payout_status: 'processing' },
    ]);
    expect((await pg.query('SELECT status FROM payout_claims')).rows).toEqual([{ status: 'provider_pending' }]);
    expect(await logs()).toEqual([]);
  });

  it('repeating finalize is idempotent and a completed claim cannot be downgraded', async () => {
    const key = await claimKey();
    const executionId = crypto.randomUUID();
    await claimRpc({ claimKey: key, executionId });
    await beginRpc({ executionId, claimKey: key, workerId: crypto.randomUUID() });

    const first = await finalizeRpc({
      executionId,
      claimKey: key,
      status: 'completed',
      providerReference: 'transfer-1',
    });
    const second = await finalizeRpc({
      executionId,
      claimKey: key,
      status: 'completed',
      providerReference: 'transfer-1',
    });
    const downgrade = await finalizeRpc({
      executionId,
      claimKey: key,
      status: 'failed',
      providerReference: 'transfer-1',
      errorCode: 'SHOULD_NOT_DOWNGRADE',
    });

    expect(first.status).toBe('completed');
    expect(second.status).toBe('completed');
    expect(downgrade.status).toBe('completed');
    expect((await logs())).toHaveLength(1);
    expect((await payoutStates()).every(row => row.payout_status === 'completed')).toBe(true);
    expect((await pg.query('SELECT status FROM payout_claims')).rows).toEqual([{ status: 'completed' }]);
  });

  it('an intermediate finalize error rolls back payments, claim and log', async () => {
    await pg.exec(`
      CREATE FUNCTION public.test_fail_payout_log() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'INJECTED_LOG_FAILURE';
      END;
      $$;
      CREATE TRIGGER test_fail_payout_log
        BEFORE INSERT ON public.payout_logs
        FOR EACH ROW EXECUTE FUNCTION public.test_fail_payout_log();
    `);

    try {
      const key = await claimKey();
      const executionId = crypto.randomUUID();
      await claimRpc({ claimKey: key, executionId });
      await beginRpc({ executionId, claimKey: key, workerId: crypto.randomUUID() });

      await expect(finalizeRpc({
        executionId,
        claimKey: key,
        status: 'completed',
        providerReference: 'transfer-1',
      })).rejects.toThrow(/INJECTED_LOG_FAILURE/);

      expect((await payoutStates()).every(row => row.payout_status === 'processing')).toBe(true);
      expect((await pg.query('SELECT status FROM payout_claims')).rows).toEqual([{ status: 'provider_pending' }]);
      expect(await logs()).toEqual([]);
    } finally {
      await pg.exec('DROP TRIGGER IF EXISTS test_fail_payout_log ON public.payout_logs; DROP FUNCTION IF EXISTS public.test_fail_payout_log();');
    }
  });

  it('recovery moves stale provider_pending to reconciliation without a provider call', async () => {
    const key = await claimKey();
    const executionId = crypto.randomUUID();
    await claimRpc({ claimKey: key, executionId });
    await beginRpc({ executionId, claimKey: key, workerId: crypto.randomUUID() });
    await pg.query("UPDATE payout_claims SET provider_pending_at = now() - interval '10 minutes' WHERE execution_id=$1", [executionId]);

    const recovered = await recoverRpc();
    expect(recovered.claims).toHaveLength(1);
    expect(recovered.claims[0]).toMatchObject({
      execution_id: executionId,
      status: 'reconciliation_required',
      error_code: 'PROVIDER_PENDING_STALE',
    });
    expect((await payoutStates()).every(row => row.payout_status === 'processing' && row.payout_error === 'PROVIDER_PENDING_STALE')).toBe(true);
    expect((await pg.query('SELECT status, error_code FROM payout_claims')).rows).toEqual([
      { status: 'reconciliation_required', error_code: 'PROVIDER_PENDING_STALE' },
    ]);
    expect((await logs())[0]).toMatchObject({ status: 'reconciliation_required', error: 'PROVIDER_PENDING_STALE' });
  });

  it('recovery does not return a provider_pending claim before its stale window', async () => {
    const key = await claimKey();
    const executionId = crypto.randomUUID();
    await claimRpc({ claimKey: key, executionId });
    await beginRpc({ executionId, claimKey: key, workerId: crypto.randomUUID() });

    const recovered = await recoverRpc();
    expect(recovered.claims).toEqual([]);
    expect((await pg.query('SELECT status FROM payout_claims')).rows).toEqual([{ status: 'provider_pending' }]);
  });

  it('recovery resumes a legacy claim key without re-deriving it', async () => {
    const key = `legacy:${crypto.randomUUID()}`;
    const executionId = crypto.randomUUID();
    await pg.query(
      `INSERT INTO payout_claims (
        execution_id, lawyer_id, payment_ids, total_amount, currency, status, idempotency_key, claim_key
      ) VALUES ($1,$2,$3::uuid[],80000,'CLP','claimed',$4,$5)`,
      [executionId, A, [P1, P2], crypto.randomUUID(), key],
    );
    await pg.query(
      'INSERT INTO payout_claim_payments (payout_claim_id,payment_id) VALUES ($1,$2),($1,$3)',
      [executionId, P1, P2],
    );
    await pg.query(
      "UPDATE payments SET payout_status='processing', payout_claim_id=$1 WHERE id IN ($2,$3)",
      [executionId, P1, P2],
    );

    const s = setup();
    const res = await s.handler();
    expect(res.status).toBe(200);
    expect((await res.json()).processed[0].status).toBe('completed');
    expect(s.provider).toHaveBeenCalledTimes(1);
    expect((await pg.query('SELECT status FROM payout_claims')).rows).toEqual([{ status: 'completed' }]);
  });

  it('finalization persistence failure remains explicit and reconciliation is durable', async () => {
    const s = setup({ failCompletion: true, failReconciliation: true }); const first = await s.run();
    expect(first.status).toBe('reconciliation_required');
    expect(first.reason).toBe('LOCAL_COMPLETION_FAILED');
    expect((await payoutStates()).every(r => r.payout_status === 'processing' && r.payout_error === null)).toBe(true);
    expect(await logs()).toEqual([]);
    expect((await pg.query('SELECT status FROM payout_claims')).rows).toEqual([{ status: 'provider_pending' }]);
    expect(s.logs.join('\n')).toContain('PAYOUT_FINALIZE_FAILED');
  });
  it('manually reconciled ambiguous payout is never transferred again', async () => {
    const s = setup({ networkFailure: true }); await s.run();
    await pg.exec("UPDATE payments SET payout_status='completed', payout_error=null");
    await s.run(); expect(s.provider).toHaveBeenCalledTimes(1);
  });
  it('missing linked account fails instead of consulting legacy profile token', async () => {
    await pg.exec('TRUNCATE mercadopago_accounts'); const s = setup();
    expect((await s.run()).status).toBe('failed'); expect(s.provider).not.toHaveBeenCalled();
    expect((await payoutStates()).every(r => r.payout_error === 'ACCOUNT_MISSING')).toBe(true);
  });
  it('claim DB error is not disguised as a normal empty claim', async () => {
    const s = setup({failClaim:true}); await expect(s.run()).rejects.toThrow('claim failed'); expect(s.provider).not.toHaveBeenCalled();
  });
  it('correct header reaches the financial path', async () => {
    const s = setup(); const res = await s.handler();
    expect(res.status).toBe(200); expect(s.provider).toHaveBeenCalledTimes(1);
    expect(s.createClient).toHaveBeenCalledTimes(1);
    expect(s.statements[0]).toContain('SELECT id, lawyer_id, lawyer_amount, currency, created_at FROM payments');
  });
  it('correct header authenticates and stops before financial logic when the client mock aborts', async () => {
    const stop = 'synthetic-stop-after-auth-never-log';
    const s = setup({ stopAfterAuth: stop });
    const res = await s.handler({ 'x-cron-secret': 'fake-cron' });
    const body = await res.text();
    expect(s.createClient).toHaveBeenCalledTimes(1);
    expect(s.statements).toEqual([]);
    expect(s.rpcCalls).toEqual([]);
    expect(s.provider).not.toHaveBeenCalled();
    expect(s.logs.join('\n')).not.toContain(stop);
    expect(body).not.toContain(stop);
    expect(res.status).toBe(500);
    expect(JSON.parse(body)).toEqual({ error: 'Internal server error' });
  });
  it('OPTIONS and GET do not authenticate or touch financial logic', async () => {
    const options = setup();
    const optionsRes = await options.handler({}, {}, 'OPTIONS');
    expect(optionsRes.status).toBe(204);
    expect(optionsRes.headers.get('access-control-allow-origin')).toBeNull();
    expect(optionsRes.headers.get('access-control-allow-credentials')).toBeNull();
    expect(options.createClient).not.toHaveBeenCalled();
    expect(options.statements).toEqual([]);
    expect(options.provider).not.toHaveBeenCalled();

    const get = setup();
    const getRes = await get.handler({}, {}, 'GET');
    expect(getRes.status).toBe(405);
    expect(getRes.headers.get('access-control-allow-origin')).toBeNull();
    expect(await getRes.text()).toBe('Method not allowed');
    expect(get.createClient).not.toHaveBeenCalled();
    expect(get.statements).toEqual([]);
    expect(get.provider).not.toHaveBeenCalled();
  });
  it('missing header returns a generic 401 without touching financial data', async () => {
    const s = setup(); const res = await s.handler({});
    expect(res.status).toBe(401); expect(await res.json()).toEqual({ error: 'Unauthorized' });
    expect(s.createClient).not.toHaveBeenCalled();
    expect(s.statements).toEqual([]); expect(s.provider).not.toHaveBeenCalled();
    expect(await states()).toEqual([{ id: P1, payout_status: 'pending' }, { id: P2, payout_status: 'pending' }]);
    expect(await logs()).toEqual([]);
  });
  it('empty header returns a generic 401 without touching financial data', async () => {
    const s = setup(); const res = await s.handler({ 'x-cron-secret': '' });
    expect(res.status).toBe(401); expect(await res.json()).toEqual({ error: 'Unauthorized' });
    expect(s.createClient).not.toHaveBeenCalled();
    expect(s.statements).toEqual([]); expect(s.provider).not.toHaveBeenCalled();
  });
  it('whitespace-only header returns a generic 401 without touching financial data', async () => {
    const s = setup(); const res = await s.handler({ 'x-cron-secret': '   ' });
    const body = await res.text();
    expect(res.status).toBe(401);
    expect(JSON.parse(body)).toEqual({ error: 'Unauthorized' });
    expect(body).not.toContain('Received');
    expect(s.createClient).not.toHaveBeenCalled();
    expect(s.statements).toEqual([]); expect(s.provider).not.toHaveBeenCalled();
  });
  it('incorrect header returns a generic 401 without touching financial data', async () => {
    const s = setup(); const res = await s.handler({ 'x-cron-secret': 'wrong-secret' });
    expect(res.status).toBe(401); expect(await res.json()).toEqual({ error: 'Unauthorized' });
    expect(s.createClient).not.toHaveBeenCalled();
    expect(s.statements).toEqual([]); expect(s.provider).not.toHaveBeenCalled();
    expect(await states()).toEqual([{ id: P1, payout_status: 'pending' }, { id: P2, payout_status: 'pending' }]);
    expect(await logs()).toEqual([]);
  });
  it('sensitive supplied header never appears in response or logs', async () => {
    const sensitive = 'synthetic-sensitive-cron-value-never-log';
    const s = setup(); const res = await s.handler({ 'x-cron-secret': sensitive });
    const body = await res.text();
    expect(res.status).toBe(401);
    expect(body).not.toContain(sensitive);
    expect(body).not.toContain('Received');
    expect(s.logs.join('\n')).not.toContain(sensitive);
    expect(s.logs.join('\n')).not.toContain('Received');
    expect(s.provider).not.toHaveBeenCalled();
  });
  it('missing configured secret fails closed with a generic configuration error', async () => {
    const s = setup({ env: { PAYOUT_CRON_SECRET: undefined } });
    const res = await s.handler();
    expect(res.status).toBe(500); expect(await res.json()).toEqual({ error: 'Configuration error' });
    expect(s.createClient).not.toHaveBeenCalled();
    expect(s.statements).toEqual([]); expect(s.provider).not.toHaveBeenCalled();
    expect(await states()).toEqual([{ id: P1, payout_status: 'pending' }, { id: P2, payout_status: 'pending' }]);
    expect(await logs()).toEqual([]);
  });
  it('empty configured secret fails closed with a generic configuration error', async () => {
    const s = setup({ env: { PAYOUT_CRON_SECRET: '' } });
    const res = await s.handler();
    expect(res.status).toBe(500); expect(await res.json()).toEqual({ error: 'Configuration error' });
    expect(s.createClient).not.toHaveBeenCalled();
    expect(s.statements).toEqual([]); expect(s.provider).not.toHaveBeenCalled();
  });
  it('whitespace-only configured secret fails closed even with a matching header', async () => {
    const s = setup({ env: { PAYOUT_CRON_SECRET: '   ' } });
    const res = await s.handler({ 'x-cron-secret': '   ' });
    expect(res.status).toBe(500); expect(await res.json()).toEqual({ error: 'Configuration error' });
    expect(s.createClient).not.toHaveBeenCalled();
    expect(s.statements).toEqual([]); expect(s.provider).not.toHaveBeenCalled();
  });
  it('null configured secret fails closed with a generic configuration error', async () => {
    const s = setup({ env: { PAYOUT_CRON_SECRET: null } });
    const res = await s.handler();
    expect(res.status).toBe(500); expect(await res.json()).toEqual({ error: 'Configuration error' });
    expect(s.createClient).not.toHaveBeenCalled();
    expect(s.statements).toEqual([]); expect(s.provider).not.toHaveBeenCalled();
  });
  it('unreadable authentication configuration fails closed without leaking details', async () => {
    const sensitive = 'synthetic-config-read-failure-never-log';
    const s = setup({ envGetThrows: sensitive });
    const res = await s.handler();
    const body = await res.text();
    expect(res.status).toBe(500); expect(body).not.toContain(sensitive);
    expect(s.logs.join('\n')).not.toContain(sensitive);
    expect(s.createClient).not.toHaveBeenCalled();
    expect(s.statements).toEqual([]); expect(s.provider).not.toHaveBeenCalled();
  });
  it('authentication comparison failure fails closed without leaking exception details', async () => {
    const sensitive = 'synthetic-digest-exception-never-log';
    const s = setup({ digestThrows: sensitive });
    const res = await s.handler({ 'x-cron-secret': 'fake-cron' });
    const body = await res.text();
    expect(s.errors.length).toBeGreaterThan(0);
    expect(s.errors.every(message => message === sensitive)).toBe(true);
    expect(res.status).toBe(500); expect(body).not.toContain(sensitive);
    expect(s.logs.join('\n')).not.toContain(sensitive);
    expect(s.createClient).not.toHaveBeenCalled();
    expect(s.statements).toEqual([]); expect(s.provider).not.toHaveBeenCalled();
  });
  it('query failure is logged sanitized and returns a generic error', async () => {
    const sensitive = 'injected claim failure';
    const s = setup({ failClaim: sensitive });
    const res = await s.handler();
    const body = await res.text();
    expect(res.status).toBe(500); expect(body).not.toContain(sensitive);
    expect(s.logs.join('\n')).not.toContain(sensitive);
    expect(s.logs.join('\n')).toContain('UNEXPECTED_ERROR');
    expect(s.provider).not.toHaveBeenCalled();
  });
});

describe('Payouts v3.1 external identity uniqueness and claim immutability', () => {
  const insertPayment = async (id, gatewayId, overrides = {}) => {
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
    await pg.query(
      `INSERT INTO payments (
        id,user_id,lawyer_id,amount,platform_fee,lawyer_amount,status,currency,
        created_at,confirmed_at,confirmation_source,payout_eligible,payment_gateway_id
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [row.id,row.user_id,row.lawyer_id,row.amount,row.platform_fee,row.lawyer_amount,
       row.status,row.currency,row.created_at,row.confirmed_at,row.confirmation_source,
       row.payout_eligible,row.payment_gateway_id],
    );
  };

  it('rejects a second non-empty payment_gateway_id including whitespace variants', async () => {
    await expect(insertPayment(crypto.randomUUID(), 'mp_payment_1'))
      .rejects.toThrow(/duplicate key|unique/i);
    await expect(insertPayment(crypto.randomUUID(), '  mp_payment_1  '))
      .rejects.toThrow(/duplicate key|unique/i);
    await expect(insertPayment(crypto.randomUUID(), 'mp_payment_1x')).resolves.toBeUndefined();
  });

  it('allows multiple null and blank gateway ids for legacy rows', async () => {
    await insertPayment(crypto.randomUUID(), null, { payout_eligible: false });
    await insertPayment(crypto.randomUUID(), null, { payout_eligible: false });
    await insertPayment(crypto.randomUUID(), '   ', { payout_eligible: false });
    await insertPayment(crypto.randomUUID(), '', { payout_eligible: false });
    expect((await pg.query('SELECT count(*)::int AS count FROM payments')).rows[0].count).toBe(6);
  });

  it('v4 migration fails closed on a historical gateway duplicate and preserves history', async () => {
    const duplicatePreflight = gatewayMigration.match(/DO \$\$[\s\S]*?PAYMENT_GATEWAY_ID_DUPLICATE[\s\S]*?\$\$;/)?.[0];
    if (!duplicatePreflight) throw new Error('v4 duplicate preflight not found');
    await pg.exec('DROP INDEX IF EXISTS public.payments_payment_gateway_id_unique');
    const duplicateId = crypto.randomUUID();
    try {
      await insertPayment(duplicateId, 'mp_payment_1');
      await expect(pg.exec(duplicatePreflight)).rejects.toThrow(/PAYMENT_GATEWAY_ID_DUPLICATE/);
      expect((await pg.query(
        'SELECT count(*)::int AS count FROM payments WHERE btrim(payment_gateway_id)=$1',
        ['mp_payment_1'],
      )).rows[0].count).toBe(2);
    } finally {
      await pg.query('DELETE FROM payments WHERE id=$1', [duplicateId]);
      await pg.exec(gatewayMigration);
    }
  });

  it('v4 migration fails closed when the expected index name has a weaker definition', async () => {
    await pg.exec('DROP INDEX IF EXISTS public.payments_payment_gateway_id_unique');
    await pg.exec('CREATE INDEX payments_payment_gateway_id_unique ON public.payments (payment_gateway_id)');
    try {
      await expect(pg.exec(gatewayMigration)).rejects.toThrow(/PAYMENTS_GATEWAY_UNIQUE_INDEX_INVALID/);
    } finally {
      await pg.exec('ROLLBACK').catch(() => {});
      await pg.exec('DROP INDEX IF EXISTS public.payments_payment_gateway_id_unique');
      await pg.exec(gatewayMigration);
    }
  });

  it('bridge rows are append-only and cannot link a payment already owned by another claim', async () => {
    const firstKey = await claimKey();
    const firstExecution = crypto.randomUUID();
    await claimRpc({ claimKey: firstKey, executionId: firstExecution });

    await expect(pg.query('UPDATE payout_claim_payments SET payment_id=$1 WHERE payment_id=$2', [P2, P1]))
      .rejects.toThrow(/PAYOUT_CLAIM_BRIDGE_UPDATE_FORBIDDEN/);
    await expect(pg.query('DELETE FROM payout_claim_payments WHERE payment_id=$1', [P1]))
      .rejects.toThrow(/PAYOUT_CLAIM_BRIDGE_DELETE_FORBIDDEN/);

    const p3 = crypto.randomUUID();
    await insertPayment(p3, 'mp_payment_3');
    const thirdKey = await claimKey(A, 'CLP', [p3], [40000]);
    await claimRpc({ claimKey: thirdKey, executionId: crypto.randomUUID(), paymentIds: [p3], amounts: [40000] });

    await expect(pg.query(
      'INSERT INTO payout_claim_payments (payout_claim_id,payment_id) VALUES ($1,$2)',
      [firstExecution, p3],
    )).rejects.toThrow(/PAYOUT_PAYMENT_ALREADY_LINKED/);
  });

  it('claim identity is immutable while lifecycle columns remain writable', async () => {
    const key = await claimKey();
    const executionId = crypto.randomUUID();
    await claimRpc({ claimKey: key, executionId });

    await expect(pg.query('UPDATE payout_claims SET total_amount=1 WHERE execution_id=$1', [executionId]))
      .rejects.toThrow(/PAYOUT_CLAIM_IDENTITY_IMMUTABLE/);
    await expect(pg.query('UPDATE payout_claims SET payment_ids=ARRAY[$1]::uuid[] WHERE execution_id=$2', [P1, executionId]))
      .rejects.toThrow(/PAYOUT_CLAIM_IDENTITY_IMMUTABLE/);
    await expect(pg.query('DELETE FROM payout_claims WHERE execution_id=$1', [executionId]))
      .rejects.toThrow(/PAYOUT_CLAIM_DELETE_FORBIDDEN/);

    await pg.query('UPDATE payout_claims SET provider_pending_at=now() WHERE execution_id=$1', [executionId]);
    expect((await pg.query('SELECT provider_pending_at FROM payout_claims WHERE execution_id=$1', [executionId]))
      .rows[0].provider_pending_at).not.toBeNull();
  });

  it('service_role can read and execute RPCs but cannot write claim tables directly', async () => {
    await pg.exec('SET ROLE service_role');
    try {
      expect((await pg.query('SELECT count(*)::int AS count FROM payout_claims')).rows[0].count).toBe(0);
      expect((await pg.query('SELECT count(*)::int AS count FROM payout_claim_payments')).rows[0].count).toBe(0);
      await expect(pg.query('INSERT INTO payout_claims (execution_id) VALUES (gen_random_uuid())'))
        .rejects.toThrow(/permission denied/);
      await expect(pg.query("UPDATE payout_claims SET status='completed'"))
        .rejects.toThrow(/permission denied/);
      await expect(pg.query('DELETE FROM payout_claims'))
        .rejects.toThrow(/permission denied/);
      await expect(pg.query('INSERT INTO payout_claim_payments (payout_claim_id,payment_id) VALUES (gen_random_uuid(),gen_random_uuid())'))
        .rejects.toThrow(/permission denied/);

      const key = await claimKey();
      const claimed = await claimRpc({ claimKey: key, executionId: crypto.randomUUID() });
      expect(claimed.status).toBe('claimed');
    } finally {
      await pg.exec('RESET ROLE');
    }
    expect((await pg.query('SELECT status FROM payout_claims')).rows).toEqual([{ status: 'claimed' }]);
  });
});
