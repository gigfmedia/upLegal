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
const remediation = read(
  'supabase/migrations/20261204120000_phase2f_production_acl_reconciliation.sql'
);
const basePayments = read('supabase/migrations/20240927020000_create_payments_tables.sql')
  .match(/CREATE TABLE[\s\S]*?\n\);/)[0]
  .replaceAll('uuid_generate_v4()', 'gen_random_uuid()');
const extensions = read('supabase/migrations/20241125150000_platform_settings_and_payouts.sql');

const ADMIN = '00000000-0000-4000-a000-000000000301';
const USER = '00000000-0000-4000-a000-000000000302';
const OTHER = '00000000-0000-4000-a000-000000000303';
const LAWYER = '00000000-0000-4000-a000-000000000304';
const PAYMENT = '00000000-0000-4000-a000-000000000311';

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

async function createDatabase({ applyRemediation = true, withDecoyPolicy = false } = {}) {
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

  await db.exec(bootstrap);
  await db.exec(bootstrap);

  await db.exec(`
    CREATE POLICY "Users can view their own payment events"
      ON public.payment_events FOR SELECT TO public
      USING (auth.uid() = user_id);
  `);

  if (withDecoyPolicy) {
    await db.exec(`
      CREATE POLICY "Users can view their own payment events archive"
        ON public.payment_events FOR SELECT TO public
        USING (auth.uid() = user_id);
    `);
  }

  await db.exec(`
    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
    GRANT ALL ON TABLE public.payment_events TO anon, authenticated, service_role;
    GRANT ALL ON TABLE public.payments TO anon, authenticated, service_role;
  `);

  await db.exec(policy);
  await db.exec(hotfix);
  await db.exec(eligibility);
  await db.exec(compatibility);
  await db.exec(enforcement);

  if (applyRemediation) {
    await db.exec(remediation);
  }

  return db;
}

async function insertPayment(db, providerPaymentId = 'mp_remediation') {
  await db.query(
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

async function payment(db) {
  return (await db.query(
    `SELECT payout_eligible, confirmation_source, payment_gateway_id
     FROM public.payments WHERE id = $1`,
    [PAYMENT]
  )).rows[0];
}

async function eventCount(db) {
  return (await db.query('SELECT count(*)::int AS n FROM public.payment_events')).rows[0].n;
}

async function tableAcl(db) {
  return (await db.query(`
    SELECT COALESCE(grantee.rolname, 'PUBLIC') AS grantee, acl.privilege_type
    FROM pg_class c
    CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl, acldefault('r', c.relowner))) acl
    LEFT JOIN pg_roles grantee ON grantee.oid = acl.grantee
    WHERE c.oid = 'public.payment_events'::regclass
      AND acl.grantee <> c.relowner
    ORDER BY grantee, acl.privilege_type
  `)).rows;
}

async function policies(db) {
  return (await db.query(`
    SELECT polname, polcmd, polpermissive, pg_get_expr(polqual, polrelid) AS qual
    FROM pg_policy
    WHERE polrelid = 'public.payment_events'::regclass
    ORDER BY polname
  `)).rows;
}

async function appointmentForeignKey(db) {
  return (await db.query(`
    SELECT con.conname, con.confrelid::regclass::text AS target,
           pg_get_constraintdef(con.oid) AS definition
    FROM pg_constraint con
    JOIN pg_attribute a
      ON a.attrelid = con.conrelid
     AND a.attnum = ANY (con.conkey)
    WHERE con.conrelid = 'public.payment_events'::regclass
      AND con.contype = 'f'
      AND a.attname = 'appointment_id'
  `)).rows;
}

afterAll(async () => {
  await Promise.all(databases.map((db) => db.close()));
});

describe('FASE 2F — remediación de producción local', { timeout: 60_000 }, () => {
  it('detecta la policy legacy exacta y la elimina sin tocar policies similares', async () => {
    const db = await createDatabase({ applyRemediation: false, withDecoyPolicy: true });

    const before = await policies(db);
    const legacy = before.find((row) => row.polname === 'Users can view their own payment events');
    expect(legacy).toMatchObject({ polcmd: 'r' });
    expect(legacy.qual).toMatch(/auth\.uid\(\).*user_id/);
    expect(before.some((row) => row.polname === 'payment_events_admin_select')).toBe(true);
    expect(
      before.some((row) => row.polname === 'Users can view their own payment events archive')
    ).toBe(true);

    await db.exec(remediation);

    const after = await policies(db);
    expect(
      after.some((row) => row.polname === 'Users can view their own payment events')
    ).toBe(false);
    expect(after.some((row) => row.polname === 'payment_events_admin_select')).toBe(true);
    expect(
      after.some((row) => row.polname === 'Users can view their own payment events archive')
    ).toBe(true);
  });

  it('revoca REFERENCES, TRIGGER y MAINTAIN de service_role y conserva el ACL mínimo', async () => {
    const db = await createDatabase({ applyRemediation: false });

    const before = await tableAcl(db);
    expect(before).toEqual(expect.arrayContaining([
      { grantee: 'authenticated', privilege_type: 'SELECT' },
      { grantee: 'service_role', privilege_type: 'INSERT' },
      { grantee: 'service_role', privilege_type: 'REFERENCES' },
      { grantee: 'service_role', privilege_type: 'TRIGGER' },
      { grantee: 'service_role', privilege_type: 'MAINTAIN' },
    ]));
    expect(before.some((row) => row.grantee === 'anon')).toBe(false);
    expect(before.some((row) => row.grantee === 'PUBLIC')).toBe(false);

    await db.exec(remediation);

    const after = await tableAcl(db);
    expect(after).toEqual([
      { grantee: 'authenticated', privilege_type: 'SELECT' },
      { grantee: 'service_role', privilege_type: 'INSERT' },
      { grantee: 'service_role', privilege_type: 'SELECT' },
    ]);

    const effective = await db.query(`
      SELECT
        has_table_privilege('service_role', 'public.payment_events', 'SELECT') AS service_select,
        has_table_privilege('service_role', 'public.payment_events', 'INSERT') AS service_insert,
        has_table_privilege('service_role', 'public.payment_events', 'REFERENCES') AS service_references,
        has_table_privilege('service_role', 'public.payment_events', 'TRIGGER') AS service_trigger,
        has_table_privilege('service_role', 'public.payment_events', 'MAINTAIN') AS service_maintain
    `);
    expect(effective.rows[0]).toEqual({
      service_select: true,
      service_insert: true,
      service_references: false,
      service_trigger: false,
      service_maintain: false,
    });
  });

  it('es idempotente sobre policy y ACL', async () => {
    const db = await createDatabase();
    const firstAcl = await tableAcl(db);
    const firstPolicies = await policies(db);

    await db.exec(remediation);

    expect(await tableAcl(db)).toEqual(firstAcl);
    expect(await policies(db)).toEqual(firstPolicies);
  });

  it('conserva el RPC del webhook y la lectura admin tras la remediación', async () => {
    const db = await createDatabase();
    await insertPayment(db, 'mp_remediation');

    await expect(
      asRole(db, 'service_role', () =>
        db.query(
          `INSERT INTO public.payment_events (event_type, payment_id, status, metadata)
           VALUES ('success', 'mp_remediation', 'completed', '{"source":"webhook"}'::jsonb)`
        )
      )
    ).rejects.toMatchObject({ code: '42501' });

    await asRole(db, 'service_role', () =>
      db.query(
        `INSERT INTO public.payment_events (event_type, payment_id, status, metadata)
         VALUES ('started', 'mp_remediation', 'pending', '{"source":"webhook"}'::jsonb)`
      )
    );

    await asRole(db, 'service_role', () =>
      db.query("SELECT public.record_webhook_payment_event('mp_remediation', 50000, NULL, NULL, '{}'::jsonb)")
    );

    expect(await eventCount(db)).toBe(2);
    await expect(payment(db)).resolves.toMatchObject({
      payout_eligible: true,
      confirmation_source: 'mercadopago_webhook',
      payment_gateway_id: 'mp_remediation',
    });

    const adminRows = await asRole(db, 'authenticated', async () => {
      return (await db.query('SELECT id FROM public.payment_events')).rows;
    }, { claims: jwtFor(ADMIN, 'admin') });
    expect(adminRows).toHaveLength(2);

    const userRows = await asRole(db, 'authenticated', async () => {
      return (await db.query('SELECT id FROM public.payment_events')).rows;
    }, { claims: jwtFor(USER, 'user') });
    expect(userRows).toHaveLength(0);

    await expect(
      asRole(db, 'anon', () => db.query('SELECT id FROM public.payment_events'))
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('detecta la FK appointment_id y no la elimina', async () => {
    const db = await createDatabase({ applyRemediation: false });
    await db.exec(`
      CREATE TABLE public.appointments (id uuid PRIMARY KEY);
      ALTER TABLE public.payment_events
        ADD CONSTRAINT payment_events_appointment_id_fkey
        FOREIGN KEY (appointment_id) REFERENCES public.appointments(id);
    `);

    const before = await appointmentForeignKey(db);
    expect(before).toEqual([
      {
        conname: 'payment_events_appointment_id_fkey',
        target: 'appointments',
        definition: 'FOREIGN KEY (appointment_id) REFERENCES appointments(id)',
      },
    ]);

    await db.exec(remediation);

    expect(await appointmentForeignKey(db)).toEqual(before);
    await expect(db.exec(bootstrap)).rejects.toThrow(
      /appointment_id must not have a foreign key/
    );
  });
});
