// @vitest-environment node
// Validación local en PostgreSQL 17 real (Docker). Se omite si Docker o la
// imagen postgres:17-alpine no están disponibles. No usa producción.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { Client } from 'pg';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const bootstrap = read('supabase/bootstrap/20261125080000_payment_events_operational_bootstrap.sql');
const policy = read('supabase/migrations/20261125090000_phase2f_payment_events_jwt_admin_policy.sql');
const hotfix = read('supabase/migrations/20261125100000_phase2f_payment_events_privilege_hotfix.sql');
const eligibility = read('supabase/migrations/20261125120000_phase2f_payout_eligibility.sql');
const compatibility = read('supabase/migrations/20261127120000_phase2f_integrity_compatibility.sql');
const enforcement = read('supabase/migrations/20261128120000_phase2f_integrity_enforcement.sql');
const remediation = read('supabase/migrations/20261204120000_phase2f_production_acl_reconciliation.sql');
const fkCompatibilityBootstrap = read('supabase/bootstrap/20261204130000_payment_events_fk_compatibility_bootstrap.sql');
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

async function asRole(client, role, fn, { claims = {} } = {}) {
  await client.query(`SET ROLE ${role}`);
  await client.query("SELECT set_config('request.jwt.claims', $1, false)", [JSON.stringify(claims)]);
  try {
    return await fn();
  } finally {
    await client.query('RESET ROLE');
    await client.query("SELECT set_config('request.jwt.claims', '', false)");
  }
}

const jwtFor = (uid, role = 'user') => ({ sub: uid, app_metadata: { role } });

async function applyBaseSchema(client) {
  await client.query(`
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
  await client.query(basePayments);
  await client.query(extensions.match(/ALTER TABLE public.payments[\s\S]*?;/)[0]);
  await client.query(`
    ALTER TABLE public.payments
      ADD COLUMN IF NOT EXISTS payment_gateway_id text,
      ADD COLUMN IF NOT EXISTS total_amount integer,
      ADD COLUMN IF NOT EXISTS appointment_id uuid,
      ADD COLUMN IF NOT EXISTS consultation_id uuid,
      ADD COLUMN IF NOT EXISTS booking_id uuid;
  `);
  await client.query(bootstrap);
  await client.query(bootstrap);
  await client.query(`
    CREATE POLICY "Users can view their own payment events"
      ON public.payment_events FOR SELECT TO public
      USING (auth.uid() = user_id);
    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
    GRANT ALL ON TABLE public.payment_events TO anon, authenticated, service_role;
    GRANT ALL ON TABLE public.payments TO anon, authenticated, service_role;
  `);
  await client.query(
    'INSERT INTO auth.users (id) VALUES ($1), ($2), ($3), ($4)',
    [ADMIN, USER, OTHER, LAWYER]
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

async function tableAcl(client) {
  return (await client.query(`
    SELECT COALESCE(grantee.rolname, 'PUBLIC') AS grantee, acl.privilege_type
    FROM pg_class c
    CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl, acldefault('r', c.relowner))) acl
    LEFT JOIN pg_roles grantee ON grantee.oid = acl.grantee
    WHERE c.oid = 'public.payment_events'::regclass
      AND acl.grantee <> c.relowner
    ORDER BY grantee, acl.privilege_type
  `)).rows;
}

async function policies(client) {
  return (await client.query(`
    SELECT polname, polcmd, polpermissive, pg_get_expr(polqual, polrelid) AS qual
    FROM pg_policy
    WHERE polrelid = 'public.payment_events'::regclass
    ORDER BY polname
  `)).rows;
}

async function appointmentForeignKey(client) {
  return (await client.query(`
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

async function appointmentForeignKeyDetails(client) {
  return (await client.query(`
    SELECT con.conname, con.confrelid::regclass::text AS target,
           pg_get_constraintdef(con.oid) AS definition,
           con.convalidated, con.confdeltype, con.confupdtype, con.confmatchtype
    FROM pg_constraint con
    JOIN pg_attribute a
      ON a.attrelid = con.conrelid
     AND a.attnum = ANY (con.conkey)
    WHERE con.conrelid = 'public.payment_events'::regclass
      AND con.contype = 'f'
      AND a.attname = 'appointment_id'
  `)).rows;
}

async function applyPhase2f(client) {
  await client.query(policy);
  await client.query(hotfix);
  await client.query(eligibility);
  await client.query(compatibility);
  await client.query(enforcement);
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

  it('bootstrap: es idempotente y conserva el contrato operativo de columnas', async () => {
    const client = await createDatabase('phase2f_bootstrap');
    await applyBaseSchema(client);

    const columns = await client.query(`
      SELECT column_name, data_type, is_nullable
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'payment_events'
      ORDER BY ordinal_position
    `);
    expect(columns.rows).toEqual([
      { column_name: 'id', data_type: 'uuid', is_nullable: 'NO' },
      { column_name: 'event_type', data_type: 'text', is_nullable: 'NO' },
      { column_name: 'user_id', data_type: 'uuid', is_nullable: 'YES' },
      { column_name: 'payment_id', data_type: 'text', is_nullable: 'YES' },
      { column_name: 'appointment_id', data_type: 'uuid', is_nullable: 'YES' },
      { column_name: 'status', data_type: 'text', is_nullable: 'YES' },
      { column_name: 'amount', data_type: 'numeric', is_nullable: 'YES' },
      { column_name: 'metadata', data_type: 'jsonb', is_nullable: 'YES' },
      { column_name: 'created_at', data_type: 'timestamp with time zone', is_nullable: 'YES' },
    ]);

    const fk = await client.query(`
      SELECT 1
      FROM pg_constraint con
      JOIN pg_attribute a
        ON a.attrelid = con.conrelid
       AND a.attnum = ANY (con.conkey)
      WHERE con.conrelid = 'public.payment_events'::regclass
        AND con.contype = 'f'
        AND a.attname = 'appointment_id'
    `);
    expect(fk.rows).toHaveLength(0);
  });

  it('compatibilidad: el webhook legacy service_role sigue insertando success', async () => {
    const client = await createDatabase('phase2f_compat');
    await applyBaseSchema(client);
    await client.query(policy);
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
    await client.query(policy);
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
    }, { claims: jwtFor(ADMIN, 'admin') });
    expect(adminRows).toHaveLength(1);

    const userRows = await asRole(client, 'authenticated', async () => {
      return (await client.query('SELECT id FROM public.payment_events')).rows;
    }, { claims: jwtFor(USER, 'user') });
    expect(userRows).toHaveLength(0);

    await expect(
      asRole(client, 'anon', () => client.query('SELECT id FROM public.payment_events'))
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      asRole(client, 'authenticated', () => client.query('TRUNCATE public.payments'))
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('remediación: elimina la policy legacy, revoca REFERENCES/TRIGGER/MAINTAIN y conserva RPC/ACL', async () => {
    const client = await createDatabase('phase2f_remediation');
    await applyBaseSchema(client);
    await applyPhase2f(client);

    const beforeAcl = await tableAcl(client);
    expect(beforeAcl).toEqual(expect.arrayContaining([
      { grantee: 'authenticated', privilege_type: 'SELECT' },
      { grantee: 'service_role', privilege_type: 'INSERT' },
      { grantee: 'service_role', privilege_type: 'REFERENCES' },
      { grantee: 'service_role', privilege_type: 'TRIGGER' },
      { grantee: 'service_role', privilege_type: 'MAINTAIN' },
    ]));

    const beforePolicies = await policies(client);
    expect(
      beforePolicies.find((row) => row.polname === 'Users can view their own payment events')
    ).toMatchObject({ polcmd: 'r' });

    await client.query(remediation);

    expect(await tableAcl(client)).toEqual([
      { grantee: 'authenticated', privilege_type: 'SELECT' },
      { grantee: 'service_role', privilege_type: 'INSERT' },
      { grantee: 'service_role', privilege_type: 'SELECT' },
    ]);

    const afterPolicies = await policies(client);
    expect(
      afterPolicies.some((row) => row.polname === 'Users can view their own payment events')
    ).toBe(false);
    expect(
      afterPolicies.some((row) => row.polname === 'payment_events_admin_select')
    ).toBe(true);

    await client.query(remediation);
    expect(await tableAcl(client)).toEqual([
      { grantee: 'authenticated', privilege_type: 'SELECT' },
      { grantee: 'service_role', privilege_type: 'INSERT' },
      { grantee: 'service_role', privilege_type: 'SELECT' },
    ]);

    await insertPayment(client, 'mp_remediation_pg17');
    await asRole(client, 'service_role', () =>
      client.query("SELECT public.record_webhook_payment_event('mp_remediation_pg17', 50000, NULL, NULL, '{}'::jsonb)")
    );

    expect(await eventCount(client)).toBe(1);
    await expect(payment(client)).resolves.toMatchObject({
      payout_eligible: true,
      confirmation_source: 'mercadopago_webhook',
      payment_gateway_id: 'mp_remediation_pg17',
    });
  });

  it('remediación: detecta la FK appointment_id y no la elimina', async () => {
    const client = await createDatabase('phase2f_remediation_fk');
    await applyBaseSchema(client);
    await applyPhase2f(client);
    await client.query(`
      CREATE TABLE public.appointments (id uuid PRIMARY KEY);
      ALTER TABLE public.payment_events
        ADD CONSTRAINT payment_events_appointment_id_fkey
        FOREIGN KEY (appointment_id) REFERENCES public.appointments(id);
    `);

    const before = await appointmentForeignKey(client);
    expect(before).toEqual([
      {
        conname: 'payment_events_appointment_id_fkey',
        target: 'appointments',
        definition: 'FOREIGN KEY (appointment_id) REFERENCES appointments(id)',
      },
    ]);

    await client.query(remediation);

    expect(await appointmentForeignKey(client)).toEqual(before);
    await expect(client.query(bootstrap)).rejects.toThrow(
      /appointment_id must not have a foreign key/
    );
  });

  it('bootstrap FK compatible: esquema sin FK sigue funcionando e idempotente', async () => {
    const client = await createDatabase('phase2f_fk_compat_no_fk');
    await applyBaseSchema(client);

    expect(await appointmentForeignKeyDetails(client)).toEqual([]);
    await client.query(fkCompatibilityBootstrap);
    await client.query(fkCompatibilityBootstrap);
    expect(await appointmentForeignKeyDetails(client)).toEqual([]);
  });

  it('bootstrap FK compatible: tolera una FK válida y no la altera', async () => {
    const client = await createDatabase('phase2f_fk_compat_valid');
    await applyBaseSchema(client);
    await client.query(`
      CREATE TABLE public.appointments (id uuid PRIMARY KEY);
      ALTER TABLE public.payment_events
        ADD CONSTRAINT payment_events_appointment_id_fkey
        FOREIGN KEY (appointment_id) REFERENCES public.appointments(id);
    `);

    const before = await appointmentForeignKeyDetails(client);
    expect(before).toEqual([
      {
        conname: 'payment_events_appointment_id_fkey',
        target: 'appointments',
        definition: 'FOREIGN KEY (appointment_id) REFERENCES appointments(id)',
        convalidated: true,
        confdeltype: 'a',
        confupdtype: 'a',
        confmatchtype: 's',
      },
    ]);

    const shape = await client.query(`
      SELECT source.data_type AS source_type,
             source.is_nullable AS source_nullable,
             target.data_type AS target_type
      FROM information_schema.columns source
      JOIN information_schema.columns target
        ON target.table_schema = 'public'
       AND target.table_name = 'appointments'
       AND target.column_name = 'id'
      WHERE source.table_schema = 'public'
        AND source.table_name = 'payment_events'
        AND source.column_name = 'appointment_id'
    `);
    expect(shape.rows[0]).toEqual({
      source_type: 'uuid',
      source_nullable: 'YES',
      target_type: 'uuid',
    });

    await client.query(fkCompatibilityBootstrap);
    await client.query(fkCompatibilityBootstrap);

    expect(await appointmentForeignKeyDetails(client)).toEqual(before);
  });

  it('bootstrap FK compatible: rechaza una FK hacia otra tabla sin eliminarla', async () => {
    const client = await createDatabase('phase2f_fk_compat_bad_target');
    await applyBaseSchema(client);
    await client.query(`
      CREATE TABLE public.other_appointments (id uuid PRIMARY KEY);
      ALTER TABLE public.payment_events
        ADD CONSTRAINT payment_events_appointment_id_fkey
        FOREIGN KEY (appointment_id) REFERENCES public.other_appointments(id);
    `);

    await expect(client.query(fkCompatibilityBootstrap)).rejects.toThrow(
      /must reference public\.appointments\(id\)/
    );

    await client.query('ROLLBACK');
    expect((await appointmentForeignKeyDetails(client))[0]).toMatchObject({
      conname: 'payment_events_appointment_id_fkey',
      target: 'other_appointments',
    });
  });

  it('bootstrap FK compatible: rechaza una FK a appointments(external_id) sin eliminarla', async () => {
    const client = await createDatabase('phase2f_fk_compat_bad_column');
    await applyBaseSchema(client);
    await client.query(`
      CREATE TABLE public.appointments (
        id uuid PRIMARY KEY,
        external_id uuid NOT NULL UNIQUE
      );
      ALTER TABLE public.payment_events
        ADD CONSTRAINT payment_events_appointment_id_fkey
        FOREIGN KEY (appointment_id) REFERENCES public.appointments(external_id);
    `);

    await expect(client.query(fkCompatibilityBootstrap)).rejects.toThrow(
      /must reference public\.appointments\(id\) of type uuid/
    );

    await client.query('ROLLBACK');
    expect((await appointmentForeignKeyDetails(client))[0]).toMatchObject({
      conname: 'payment_events_appointment_id_fkey',
      target: 'appointments',
    });
  });

  it('bootstrap FK compatible: rechaza una FK NOT VALID sin eliminarla', async () => {
    const client = await createDatabase('phase2f_fk_compat_not_valid');
    await applyBaseSchema(client);
    await client.query(`
      CREATE TABLE public.appointments (id uuid PRIMARY KEY);
      ALTER TABLE public.payment_events
        ADD CONSTRAINT payment_events_appointment_id_fkey
        FOREIGN KEY (appointment_id) REFERENCES public.appointments(id)
        NOT VALID;
    `);

    await expect(client.query(fkCompatibilityBootstrap)).rejects.toThrow(
      /must be validated/
    );

    await client.query('ROLLBACK');
    expect((await appointmentForeignKeyDetails(client))[0]).toMatchObject({
      conname: 'payment_events_appointment_id_fkey',
      convalidated: false,
    });
  });

  it('bootstrap FK compatible: preserva la integridad referencial', async () => {
    const client = await createDatabase('phase2f_fk_compat_integrity');
    await applyBaseSchema(client);
    await client.query(`
      CREATE TABLE public.appointments (id uuid PRIMARY KEY);
      ALTER TABLE public.payment_events
        ADD CONSTRAINT payment_events_appointment_id_fkey
        FOREIGN KEY (appointment_id) REFERENCES public.appointments(id);
    `);
    await client.query(fkCompatibilityBootstrap);

    const appointment = '00000000-0000-4000-a000-000000000401';
    const missing = '00000000-0000-4000-a000-000000000499';
    await client.query('INSERT INTO public.appointments (id) VALUES ($1)', [appointment]);

    await expect(
      client.query(
        `INSERT INTO public.payment_events (event_type, appointment_id, status)
         VALUES ('started', $1, 'pending')`,
        [missing]
      )
    ).rejects.toMatchObject({ code: '23503' });

    await client.query(
      `INSERT INTO public.payment_events (event_type, appointment_id, status)
       VALUES ('started', $1, 'pending')`,
      [appointment]
    );
    expect(await eventCount(client)).toBe(1);

    await expect(
      client.query('DELETE FROM public.appointments WHERE id = $1', [appointment])
    ).rejects.toMatchObject({ code: '23503' });
  });
});
