// @vitest-environment node
import { afterAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const bootstrap = read('supabase/bootstrap/20261125080000_payment_events_operational_bootstrap.sql');
const forward = read(
  'supabase/migrations/20261210120000_phase2f_forward_jwt_admin_policy.sql'
);

const ADMIN = '00000000-0000-4000-a000-000000000401';
const USER = '00000000-0000-4000-a000-000000000402';
const OTHER = '00000000-0000-4000-a000-000000000403';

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

async function createDatabase() {
  const db = new PGlite();
  databases.push(db);

  await db.exec(`
    CREATE ROLE anon NOLOGIN;
    CREATE ROLE authenticated NOLOGIN;
    CREATE ROLE service_role NOLOGIN BYPASSRLS;
    CREATE SCHEMA auth;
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
  `);

  await db.exec(bootstrap);

  await db.exec(`
    CREATE TABLE public.profiles (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL,
      role text NOT NULL DEFAULT 'user'
    );
    GRANT SELECT ON TABLE public.profiles TO authenticated;

    CREATE POLICY "Admins can view all payment events"
      ON public.payment_events FOR SELECT TO authenticated
      USING (EXISTS (
        SELECT 1 FROM public.profiles
        WHERE profiles.id = auth.uid()
          AND profiles.role = 'admin'
      ));

    CREATE POLICY "Authenticated users can insert payment events"
      ON public.payment_events FOR INSERT TO PUBLIC
      WITH CHECK (true);

    CREATE POLICY "Enable insert for admins"
      ON public.payment_events FOR INSERT TO authenticated
      WITH CHECK (EXISTS (
        SELECT 1 FROM public.profiles
        WHERE profiles.user_id = auth.uid()
          AND profiles.role = 'admin'
      ));

    CREATE POLICY "Enable insert for authenticated users"
      ON public.payment_events FOR INSERT TO authenticated
      WITH CHECK (true);

    CREATE POLICY "Enable select for admins v2"
      ON public.payment_events FOR SELECT TO authenticated
      USING (EXISTS (
        SELECT 1 FROM public.profiles
        WHERE profiles.user_id = auth.uid()
          AND profiles.role = 'admin'
      ));

    CREATE POLICY "Service role can manage payment events"
      ON public.payment_events FOR ALL TO service_role
      USING (true)
      WITH CHECK (true);

    CREATE POLICY "Users can view their own payment events"
      ON public.payment_events FOR SELECT TO PUBLIC
      USING (auth.uid() = user_id);

    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
    REVOKE ALL ON TABLE public.payment_events FROM PUBLIC, anon, authenticated;
    GRANT SELECT ON TABLE public.payment_events TO authenticated;
    GRANT ALL ON TABLE public.payment_events TO service_role;
  `);

  await db.query(
    `INSERT INTO public.payment_events (event_type, user_id, payment_id, status)
     VALUES ('success', $1, 'mp_forward_1', 'completed'),
            ('success', $2, 'mp_forward_2', 'completed')`,
    [USER, OTHER]
  );

  return db;
}

async function policies(db) {
  return (await db.query(`
    SELECT polname, polcmd, polpermissive, polroles,
           pg_get_expr(polqual, polrelid) AS qual,
           pg_get_expr(polwithcheck, polrelid) AS check_expression
    FROM pg_policy
    WHERE polrelid = 'public.payment_events'::regclass
    ORDER BY polname
  `)).rows;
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

async function eventCount(db) {
  return (await db.query('SELECT count(*)::int AS n FROM public.payment_events')).rows[0].n;
}

afterAll(async () => {
  await Promise.all(databases.map((db) => db.close()));
});

describe('FASE 2F — forward migration local de policy admin JWT', { timeout: 60_000 }, () => {
  it('retira las policies cliente legacy y deja solo JWT admin y service_role', async () => {
    const db = await createDatabase();
    const beforeAcl = await tableAcl(db);

    await db.exec(forward);

    const after = await policies(db);
    expect(after.map((row) => row.polname)).toEqual([
      'Service role can manage payment events',
      'payment_events_admin_select',
    ]);

    const adminPolicy = after.find((row) => row.polname === 'payment_events_admin_select');
    expect(adminPolicy).toMatchObject({
      polcmd: 'r',
      polpermissive: true,
      check_expression: null,
    });
    expect(adminPolicy.qual).toMatch(/(?:public\.)?security_platform_admin\(\)/);

    const servicePolicy = after.find(
      (row) => row.polname === 'Service role can manage payment events'
    );
    expect(servicePolicy).toMatchObject({ polcmd: '*', polpermissive: true });

    expect(await tableAcl(db)).toEqual(beforeAcl);
  });

  it('mantiene lectura admin JWT y bloquea lectura cliente no admin', async () => {
    const db = await createDatabase();
    await db.exec(forward);

    const adminRows = await asRole(db, 'authenticated', async () => {
      return (await db.query('SELECT id FROM public.payment_events')).rows;
    }, { claims: jwtFor(ADMIN, 'admin') });
    expect(adminRows).toHaveLength(2);

    const superAdminRows = await asRole(db, 'authenticated', async () => {
      return (await db.query('SELECT id FROM public.payment_events')).rows;
    }, { claims: jwtFor(ADMIN, 'superadmin') });
    expect(superAdminRows).toHaveLength(2);

    const userRows = await asRole(db, 'authenticated', async () => {
      return (await db.query('SELECT id FROM public.payment_events')).rows;
    }, { claims: jwtFor(USER, 'user') });
    expect(userRows).toHaveLength(0);

    await expect(
      asRole(db, 'anon', () => db.query('SELECT id FROM public.payment_events'))
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      asRole(db, 'authenticated', () =>
        db.query(
          `INSERT INTO public.payment_events (event_type, user_id, payment_id)
           VALUES ('started', $1, 'mp_forward_3')`,
          [USER]
        )
      )
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('conserva acceso de service_role y elimina el insert legacy TO PUBLIC', async () => {
    const db = await createDatabase();
    await db.exec(forward);

    await asRole(db, 'service_role', () =>
      db.query(
        `INSERT INTO public.payment_events (event_type, user_id, payment_id)
         VALUES ('started', $1, 'mp_forward_4')`,
        [USER]
      )
    );

    expect(await eventCount(db)).toBe(3);
  });

  it('es idempotente y no altera grants ni service_role', async () => {
    const db = await createDatabase();
    const beforeAcl = await tableAcl(db);

    await db.exec(forward);
    const firstAcl = await tableAcl(db);
    const firstPolicies = await policies(db);

    await db.exec(forward);

    expect(await tableAcl(db)).toEqual(firstAcl);
    expect(await policies(db)).toEqual(firstPolicies);
    expect(firstAcl).toEqual(beforeAcl);
  });

  it('no elimina una policy desconocida basada en profiles y aborta con rollback', async () => {
    const db = await createDatabase();
    await db.exec(`
      CREATE POLICY "Legacy dynamic profiles read"
        ON public.payment_events FOR SELECT TO authenticated
        USING (EXISTS (
          SELECT 1 FROM public.profiles
          WHERE profiles.user_id = auth.uid()
            AND profiles.role = 'admin'
        ));
    `);
    const before = await policies(db);
    const beforeAcl = await tableAcl(db);

    await expect(db.exec(forward)).rejects.toThrow(
      /Legacy profiles-based SELECT\/ALL policies remain/
    );
    await db.exec('ROLLBACK');

    const after = await policies(db);
    expect(after).toEqual(before);
    expect(after.some((row) => row.polname === 'Legacy dynamic profiles read')).toBe(true);
    expect(
      after.some((row) => row.polname === 'Service role can manage payment events')
    ).toBe(true);
    expect(await tableAcl(db)).toEqual(beforeAcl);
  });

  it('no elimina una policy desconocida de escritura y aborta con rollback', async () => {
    const db = await createDatabase();
    await db.exec(`
      CREATE POLICY "Legacy unknown profiles insert"
        ON public.payment_events FOR INSERT TO authenticated
        WITH CHECK (EXISTS (
          SELECT 1 FROM public.profiles
          WHERE profiles.user_id = auth.uid()
            AND profiles.role = 'admin'
        ));
    `);
    const before = await policies(db);

    await expect(db.exec(forward)).rejects.toThrow(
      /No permissive write policy may apply to client roles/
    );
    await db.exec('ROLLBACK');

    const after = await policies(db);
    expect(after).toEqual(before);
    expect(
      after.some((row) => row.polname === 'Legacy unknown profiles insert')
    ).toBe(true);
    expect(
      after.some((row) => row.polname === 'Service role can manage payment events')
    ).toBe(true);
  });

  it('aborta y revierte si queda una policy cliente restrictiva inesperada', async () => {
    const db = await createDatabase();
    await db.exec(`
      CREATE POLICY "Unknown restrictive read"
        ON public.payment_events AS RESTRICTIVE FOR SELECT TO authenticated
        USING (true);
    `);
    const before = await policies(db);

    await expect(db.exec(forward)).rejects.toThrow(
      /Unexpected client policy remains/
    );
    await db.exec('ROLLBACK');

    const after = await policies(db);
    expect(after).toEqual(before);
    expect(after.some((row) => row.polname === 'Unknown restrictive read')).toBe(true);
    expect(
      after.some((row) => row.polname === 'Service role can manage payment events')
    ).toBe(true);
  });

  it('aborta y revierte si queda una policy cliente desconocida', async () => {
    const db = await createDatabase();
    await db.exec(`
      CREATE POLICY "Unknown client read"
        ON public.payment_events FOR SELECT TO authenticated
        USING (true);
    `);
    const before = await policies(db);

    await expect(db.exec(forward)).rejects.toThrow(
      /No permissive SELECT\/ALL policy other than the JWT admin policy/
    );
    await db.exec('ROLLBACK');

    expect(await policies(db)).toEqual(before);
  });

  it('aborta y revierte si authenticated conserva un grant de escritura', async () => {
    const db = await createDatabase();
    await db.exec('GRANT INSERT ON TABLE public.payment_events TO authenticated');
    const before = await policies(db);
    const beforeAcl = await tableAcl(db);

    await expect(db.exec(forward)).rejects.toThrow(
      /authenticated must not have write/
    );
    await db.exec('ROLLBACK');

    expect(await policies(db)).toEqual(before);
    expect(await tableAcl(db)).toEqual(beforeAcl);
  });

  it('aborta si RLS está deshabilitado', async () => {
    const db = await createDatabase();
    await db.exec('ALTER TABLE public.payment_events DISABLE ROW LEVEL SECURITY');

    await expect(db.exec(forward)).rejects.toThrow(
      /RLS must be enabled on public\.payment_events/
    );
    await db.exec('ROLLBACK');
  });

  it('aborta si falta security_platform_admin() o su EXECUTE para authenticated', async () => {
    const db = await createDatabase();
    await db.exec('DROP FUNCTION public.security_platform_admin()');

    await expect(db.exec(forward)).rejects.toThrow(
      /public\.security_platform_admin\(\) must exist/
    );
    await db.exec('ROLLBACK');

    const db2 = await createDatabase();
    await db2.exec(
      'REVOKE EXECUTE ON FUNCTION public.security_platform_admin() FROM PUBLIC, authenticated'
    );

    await expect(db2.exec(forward)).rejects.toThrow(
      /authenticated must have EXECUTE on public\.security_platform_admin\(\)/
    );
    await db2.exec('ROLLBACK');
  });
});
