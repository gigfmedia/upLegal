// @vitest-environment node
import { afterAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const bootstrap = read('supabase/bootstrap/20261125080000_payment_events_operational_bootstrap.sql');
const policy = read('supabase/migrations/20261125090000_phase2f_payment_events_jwt_admin_policy.sql');
const hotfix = read('supabase/migrations/20261125100000_phase2f_payment_events_privilege_hotfix.sql');
const eligibility = read('supabase/migrations/20261125120000_phase2f_payout_eligibility.sql');
const compatibility = read('supabase/migrations/20261127120000_phase2f_integrity_compatibility.sql');
const enforcement = read('supabase/migrations/20261128120000_phase2f_integrity_enforcement.sql');
const basePayments = read('supabase/migrations/20240927020000_create_payments_tables.sql')
  .match(/CREATE TABLE[\s\S]*?\n\);/)[0]
  .replaceAll('uuid_generate_v4()', 'gen_random_uuid()');
const extensions = read('supabase/migrations/20241125150000_platform_settings_and_payouts.sql');

const ADMIN = '00000000-0000-4000-a000-000000000101';
const USER = '00000000-0000-4000-a000-000000000102';
const OTHER = '00000000-0000-4000-a000-000000000103';
const LAWYER = '00000000-0000-4000-a000-000000000104';
const PAYMENT = '00000000-0000-4000-a000-000000000111';

const databases = [];

const jwtFor = (uid, role = 'user') => ({ sub: uid, app_metadata: { role } });

async function asRole(db, role, fn, { claims = {} } = {}) {
  await db.exec(`SET ROLE ${role}`);
  await db.query("SELECT set_config('request.jwt.claims', $1, false)", [JSON.stringify(claims)]);
  try {
    return await fn();
  } finally {
    await db.exec('RESET ROLE');
    await db.query("SELECT set_config('request.jwt.claims', '', false)");
  }
}

async function createDatabase({
  withPolicy = true,
  withLegacyPolicy = false,
  applyHotfix = true,
  withEnforcement = false,
} = {}) {
  const db = new PGlite();
  databases.push(db);

  await db.exec(`
    CREATE ROLE anon NOLOGIN;
    CREATE ROLE authenticated NOLOGIN;
    CREATE ROLE service_role NOLOGIN BYPASSRLS;
    CREATE SCHEMA auth;
    CREATE TABLE auth.users (id uuid PRIMARY KEY);
    CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$
      SELECT COALESCE(NULLIF(current_setting('request.jwt.claims', true), ''), '{}')::jsonb
    $$;
    CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
      SELECT CASE
        WHEN current_user IN ('postgres', 'service_role') THEN 'service_role'
        ELSE current_user
      END
    $$;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
      SELECT NULLIF(auth.jwt()->>'sub', '')::uuid
    $$;
    CREATE FUNCTION public.security_platform_admin() RETURNS boolean LANGUAGE sql STABLE
    SET search_path = '' AS $$
      SELECT COALESCE(auth.jwt()->'app_metadata'->>'role' IN ('admin', 'superadmin'), false)
    $$;
    GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
    GRANT EXECUTE ON FUNCTION auth.jwt(), auth.role(), auth.uid()
      TO anon, authenticated, service_role;
    GRANT EXECUTE ON FUNCTION public.security_platform_admin()
      TO anon, authenticated, service_role;
    CREATE TABLE public.services (id uuid PRIMARY KEY);
  `);

  await db.query(
    'INSERT INTO auth.users (id) VALUES ($1), ($2), ($3), ($4)',
    [ADMIN, USER, OTHER, LAWYER]
  );

  await db.exec(basePayments);
  await db.exec(extensions.match(/ALTER TABLE public.payments[\s\S]*?;/)[0]);
  await db.exec(`
    ALTER TABLE public.payments
      ADD COLUMN IF NOT EXISTS payment_gateway_id text,
      ADD COLUMN IF NOT EXISTS total_amount integer,
      ADD COLUMN IF NOT EXISTS appointment_id uuid,
      ADD COLUMN IF NOT EXISTS consultation_id uuid,
      ADD COLUMN IF NOT EXISTS booking_id uuid;
  `);

  if (withLegacyPolicy) {
    await db.exec(`
      CREATE TABLE public.profiles (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL,
        role text NOT NULL DEFAULT 'user'
      );
      GRANT SELECT ON TABLE public.profiles TO authenticated;
    `);
  }

  await db.exec(bootstrap);
  await db.exec(bootstrap);

  if (withLegacyPolicy) {
    await db.exec(`
      CREATE POLICY "Enable select for admins v2"
        ON public.payment_events FOR SELECT TO authenticated
        USING (EXISTS (
          SELECT 1 FROM public.profiles
          WHERE profiles.user_id = auth.uid()
            AND profiles.role = 'admin'
        ));
    `);
  }

  await db.exec(`
    CREATE POLICY "Users can view their own payment events"
      ON public.payment_events FOR SELECT TO public
      USING (auth.uid() = user_id);
    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
    GRANT ALL ON TABLE public.payment_events TO anon, authenticated, service_role;
    GRANT ALL ON TABLE public.payments TO anon, authenticated, service_role;
  `);

  if (withPolicy) {
    await db.exec(policy);
  }

  if (applyHotfix) {
    await db.exec(hotfix);
    await db.exec(eligibility);
    await db.exec(compatibility);
    if (withEnforcement) {
      await db.exec(enforcement);
    }
  }

  return db;
}

async function insertPayment(db, {
  id = PAYMENT,
  providerPaymentId = 'mp_hotfix',
  status = 'succeeded',
  currency = 'CLP',
  amount = 50000,
  platformFee = 10000,
  lawyerAmount = 40000,
} = {}) {
  await db.query(
    `INSERT INTO public.payments (
       id, user_id, lawyer_id, amount, platform_fee, lawyer_amount, currency, status, metadata
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [
      id,
      USER,
      LAWYER,
      amount,
      platformFee,
      lawyerAmount,
      currency,
      status,
      JSON.stringify({ provider: 'mercadopago', provider_payment_id: providerPaymentId }),
    ]
  );
}

async function insertSuccessEvent(db, { paymentId = 'mp_hotfix', userId = OTHER } = {}) {
  await db.query(
    `INSERT INTO public.payment_events (event_type, user_id, payment_id, status, metadata)
     VALUES ('success', $1, $2, 'completed', jsonb_build_object('source', 'webhook'))`,
    [userId, paymentId]
  );
}

async function payment(db, id = PAYMENT) {
  return (await db.query(
    `SELECT payout_eligible, confirmed_at, confirmation_source, payment_gateway_id
     FROM public.payments WHERE id = $1`,
    [id]
  )).rows[0];
}

afterAll(async () => {
  await Promise.all(databases.map((db) => db.close()));
});

describe('FASE 2F — hotfix de privilegios y compatibilidad admin', { timeout: 60_000 }, () => {
  it('revoca escrituras cliente en payment_events y TRUNCATE en payments sin tocar service_role', async () => {
    const db = await createDatabase();

    const acl = await db.query(`
      SELECT
        has_table_privilege('anon', 'public.payment_events', 'SELECT') AS anon_select,
        has_table_privilege('anon', 'public.payment_events', 'INSERT') AS anon_insert,
        has_table_privilege('authenticated', 'public.payment_events', 'SELECT') AS auth_select,
        has_table_privilege('authenticated', 'public.payment_events', 'INSERT') AS auth_insert,
        has_table_privilege('authenticated', 'public.payment_events', 'UPDATE') AS auth_update,
        has_table_privilege('authenticated', 'public.payment_events', 'DELETE') AS auth_delete,
        has_table_privilege('authenticated', 'public.payment_events', 'TRUNCATE') AS auth_truncate,
        has_table_privilege('service_role', 'public.payment_events', 'SELECT') AS service_select,
        has_table_privilege('service_role', 'public.payment_events', 'INSERT') AS service_insert,
        has_table_privilege('service_role', 'public.payment_events', 'UPDATE') AS service_update,
        has_table_privilege('service_role', 'public.payment_events', 'DELETE') AS service_delete,
        has_table_privilege('service_role', 'public.payment_events', 'TRUNCATE') AS service_truncate,
        has_table_privilege('authenticated', 'public.payments', 'TRUNCATE') AS auth_payments_truncate,
        has_table_privilege('service_role', 'public.payments', 'TRUNCATE') AS service_payments_truncate
    `);

    expect(acl.rows[0]).toEqual({
      anon_select: false,
      anon_insert: false,
      auth_select: true,
      auth_insert: false,
      auth_update: false,
      auth_delete: false,
      auth_truncate: false,
      service_select: true,
      service_insert: true,
      service_update: true,
      service_delete: true,
      service_truncate: true,
      auth_payments_truncate: false,
      service_payments_truncate: true,
    });
  });

  it('mantiene SELECT admin por JWT y niega SELECT a no-admin y anon', async () => {
    const db = await createDatabase();
    await insertSuccessEvent(db, { userId: OTHER });

    const adminRows = await asRole(db, 'authenticated', async () => {
      return (await db.query('SELECT id FROM public.payment_events')).rows;
    }, { claims: jwtFor(ADMIN, 'admin') });
    expect(adminRows).toHaveLength(1);

    const userRows = await asRole(db, 'authenticated', async () => {
      return (await db.query('SELECT id FROM public.payment_events')).rows;
    }, { claims: jwtFor(USER, 'user') });
    expect(userRows).toHaveLength(0);

    await expect(
      asRole(db, 'anon', () => db.query('SELECT id FROM public.payment_events'))
    ).rejects.toMatchObject({ code: '42501' });

    const serviceRows = await asRole(db, 'service_role', async () => {
      return (await db.query('SELECT id FROM public.payment_events')).rows;
    });
    expect(serviceRows).toHaveLength(1);
  });

  it('reemplaza la policy legacy de profiles por la policy JWT', async () => {
    const db = await createDatabase({ withLegacyPolicy: true });

    const policies = await db.query(`
      SELECT polname, pg_get_expr(polqual, polrelid) AS qual
      FROM pg_policy
      WHERE polrelid = 'public.payment_events'::regclass
    `);
    expect(policies.rows.some((row) => row.qual?.includes('profiles'))).toBe(false);
    expect(policies.rows.some((row) => row.polname === 'payment_events_admin_select')).toBe(true);
  });

  it('bloquea INSERT/UPDATE/DELETE/TRUNCATE cliente en payment_events', async () => {
    const db = await createDatabase();
    await insertSuccessEvent(db);

    await expect(
      asRole(db, 'authenticated', () =>
        db.query(
          `INSERT INTO public.payment_events (event_type, payment_id, status, metadata)
           VALUES ('started', 'mp_client', 'pending', '{"source":"client"}'::jsonb)`
        )
      )
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      asRole(db, 'authenticated', () =>
        db.query("UPDATE public.payment_events SET amount = 1 WHERE event_type = 'success'")
      )
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      asRole(db, 'authenticated', () =>
        db.query("DELETE FROM public.payment_events WHERE event_type = 'success'")
      )
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      asRole(db, 'authenticated', () => db.exec('TRUNCATE public.payment_events'))
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      asRole(db, 'authenticated', () => db.exec('TRUNCATE public.payments'))
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('el webhook legacy con service_role sigue insertando success antes de 2F-2b', async () => {
    const db = await createDatabase({ withEnforcement: false });
    await insertPayment(db);

    await asRole(db, 'service_role', () =>
      db.query(
        `INSERT INTO public.payment_events (event_type, payment_id, status, amount, metadata)
         VALUES ('success', 'mp_hotfix', 'completed', 50000, '{"source":"webhook"}'::jsonb)`
      )
    );

    expect((await db.query('SELECT count(*)::int AS n FROM public.payment_events')).rows[0].n).toBe(1);
    await expect(payment(db)).resolves.toMatchObject({
      payout_eligible: true,
      confirmation_source: 'mercadopago_webhook',
      payment_gateway_id: 'mp_hotfix',
    });
  });

  it('2F-2b bloquea INSERT directo de success y el RPC sigue funcionando', async () => {
    const db = await createDatabase({ withEnforcement: true });
    await insertPayment(db);

    await expect(
      asRole(db, 'service_role', () =>
        db.query(
          `INSERT INTO public.payment_events (event_type, payment_id, status, metadata)
           VALUES ('success', 'mp_hotfix', 'completed', '{"source":"webhook"}'::jsonb)`
        )
      )
    ).rejects.toMatchObject({ code: '42501' });

    await asRole(db, 'service_role', () =>
      db.query("SELECT public.record_webhook_payment_event('mp_hotfix', 50000, NULL, NULL, '{}'::jsonb)")
    );

    expect((await db.query('SELECT count(*)::int AS n FROM public.payment_events')).rows[0].n).toBe(1);
    await expect(payment(db)).resolves.toMatchObject({
      payout_eligible: true,
      confirmation_source: 'mercadopago_webhook',
      payment_gateway_id: 'mp_hotfix',
    });

    const acl = await db.query(`
      SELECT
        has_table_privilege('authenticated', 'public.payment_events', 'SELECT') AS auth_select,
        has_table_privilege('authenticated', 'public.payment_events', 'INSERT') AS auth_insert,
        has_table_privilege('service_role', 'public.payment_events', 'SELECT') AS service_select,
        has_table_privilege('service_role', 'public.payment_events', 'INSERT') AS service_insert,
        has_table_privilege('service_role', 'public.payment_events', 'UPDATE') AS service_update,
        has_table_privilege('service_role', 'public.payment_events', 'DELETE') AS service_delete,
        has_table_privilege('service_role', 'public.payment_events', 'TRUNCATE') AS service_truncate
    `);
    expect(acl.rows[0]).toEqual({
      auth_select: true,
      auth_insert: false,
      service_select: true,
      service_insert: true,
      service_update: false,
      service_delete: false,
      service_truncate: false,
    });

    const adminRows = await asRole(db, 'authenticated', async () => {
      return (await db.query('SELECT id FROM public.payment_events')).rows;
    }, { claims: jwtFor(ADMIN, 'admin') });
    expect(adminRows).toHaveLength(1);
  });

  it('el hotfix es idempotente', async () => {
    const db = await createDatabase();
    await expect(db.exec(hotfix)).resolves.toBeDefined();
  });

  it('el hotfix aborta si no existe una policy SELECT JWT exacta', async () => {
    const db = await createDatabase({ withPolicy: false, applyHotfix: false });
    await expect(db.exec(hotfix)).rejects.toThrow(/Exactly one permissive SELECT policy/);
  });

  it('el hotfix aborta si la policy JWT no es exacta', async () => {
    const db = await createDatabase({ withPolicy: false, applyHotfix: false });
    await db.exec(`
      CREATE POLICY payment_events_admin_select
        ON public.payment_events FOR SELECT TO authenticated
        USING (public.security_platform_admin() OR true);
    `);
    await expect(db.exec(hotfix)).rejects.toThrow(/Exactly one permissive SELECT policy/);
  });

  it('el hotfix aborta si queda una policy SELECT legacy de profiles', async () => {
    const db = await createDatabase({ withPolicy: false, withLegacyPolicy: true, applyHotfix: false });
    await db.exec(`
      CREATE POLICY payment_events_admin_select
        ON public.payment_events FOR SELECT TO authenticated
        USING (public.security_platform_admin());
    `);
    await expect(db.exec(hotfix)).rejects.toThrow(/profiles-based SELECT policies/);
  });

  it('el bootstrap aborta si una columna existente es incompatible', async () => {
    const db = new PGlite();
    databases.push(db);
    await db.exec(`
      CREATE TABLE public.payment_events (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        event_type uuid NOT NULL
      );
    `);
    await expect(db.exec(bootstrap)).rejects.toThrow(/event_type/);
  });
});
