// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { createAuthorization } from './authorization.mjs';

const id = n => `00000000-0000-4000-a000-${String(n).padStart(12, '0')}`;
const USER = id(1), OTHER = id(2), LAWYER = id(3);

const source = readFileSync(new URL('../../server.mjs', import.meta.url), 'utf8');
const ast = ts.createSourceFile('server.mjs', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);

function loadRoute(path, context) {
  const routes = new Map();
  const app = { post: (routePath, ...handlers) => routes.set(`POST ${routePath}`, handlers) };
  for (const node of ast.statements) {
    const call = ts.isExpressionStatement(node) ? node.expression : null;
    if (!call || !ts.isCallExpression(call) || !ts.isPropertyAccessExpression(call.expression)
      || call.expression.expression.getText(ast) !== 'app' || !ts.isStringLiteral(call.arguments[0])) continue;
    if (call.arguments[0].text !== path) continue;
    vm.runInNewContext(node.getText(ast), { app, console, ...context });
  }
  return routes;
}

function setup({ user, profiles = [], updateError = null, path, authorization = 'Bearer valid' }) {
  const tables = { profiles: profiles.map(p => ({ ...p })) };
  const writes = [];
  const supabase = {
    auth: {
      getUser: async token => token === 'valid'
        ? { data: { user }, error: null }
        : { data: { user: null }, error: new Error('Invalid token') },
    },
    from: vi.fn(table => {
      const filters = [];
      let values;
      let operation = 'select';
      let selected = false;
      const builder = {
        select() { selected = true; return builder; },
        eq(key, value) { filters.push(row => row[key] === value); return builder; },
        or(expr) {
          const clauses = String(expr).split(',').map(part => {
            const match = /^(\w+)\.eq\.(.+)$/.exec(part.trim());
            return row => row[match[1]] === match[2];
          });
          filters.push(row => clauses.some(fn => fn(row)));
          return builder;
        },
        update(payload) { operation = 'update'; values = payload; return builder; },
        then(resolve, reject) {
          if (updateError) return Promise.resolve({ data: null, error: updateError }).then(resolve, reject);
          let rows = (tables[table] || []).filter(row => filters.every(fn => fn(row)));
          if (operation === 'update') {
            writes.push({ table, operation, values });
            const matched = new Set(rows);
            tables[table] = (tables[table] || []).map(row => {
              if (!matched.has(row)) return row;
              const updated = { ...row, ...values };
              rows = rows.map(r => (r === row ? updated : r));
              return updated;
            });
            return Promise.resolve({ data: selected ? rows : null, error: null }).then(resolve, reject);
          }
          return Promise.resolve({ data: selected ? rows : (rows[0] || null), error: null }).then(resolve, reject);
        },
      };
      return builder;
    }),
  };
  const auth = createAuthorization({ supabase });
  const routes = loadRoute(path, { supabase, ...auth, console });
  async function execute(body, authHeader = authorization) {
    const res = { code: 200, body: undefined, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
    const req = { headers: authHeader === null ? {} : { authorization: authHeader }, body };
    const handlers = routes.get(`POST ${path}`);
    expect(handlers, 'route').toBeDefined();
    const dispatch = async i => handlers[i]?.(req, res, () => dispatch(i + 1));
    await dispatch(0);
    return { res, tables, writes, supabase };
  }
  return { execute, tables, writes, supabase };
}

const lawyerUser = (role = 'lawyer') => ({
  id: USER,
  email: 'abogado@example.cl',
  app_metadata: role === 'lawyer' ? {} : { role },
  user_metadata: {},
});

describe('POST /api/profile/public-listing — consentimiento y verificación', () => {
  const path = '/api/profile/public-listing';

  it('sin token responde 401 sin tocar la base', async () => {
    const s = setup({ user: lawyerUser(), profiles: [{ id: USER, user_id: USER, public_listing_enabled: false }], path });
    const { res, supabase } = await s.execute({ enabled: true, consent: true }, null);
    expect(res.code).toBe(401);
    expect(supabase.from).not.toHaveBeenCalled();
  });

  it('activa solo con consentimiento explícito true', async () => {
    const s = setup({ user: lawyerUser(), profiles: [{ id: USER, user_id: USER, public_listing_enabled: false }], path });
    const { res, tables, writes } = await s.execute({ enabled: true, consent: false });
    expect(res.code).toBe(400);
    expect(writes).toEqual([]);
    expect(tables.profiles[0].public_listing_enabled).toBe(false);

    const ok = await s.execute({ enabled: true, consent: true });
    expect(ok.res.code).toBe(200);
    expect(ok.res.body).toEqual({ success: true, public_listing_enabled: true });
    expect(ok.tables.profiles[0].public_listing_enabled).toBe(true);
  });

  it('enabled debe ser booleano', async () => {
    const s = setup({ user: lawyerUser(), profiles: [{ id: USER, user_id: USER }], path });
    for (const enabled of ['true', 1, null, undefined]) {
      const { res } = await s.execute({ enabled, consent: true });
      expect(res.code).toBe(400);
    }
  });

  it('puede retirar la publicación sin consentimiento y devuelve el estado real', async () => {
    const s = setup({ user: lawyerUser(), profiles: [{ id: USER, user_id: USER, public_listing_enabled: true }], path });
    const { res, tables } = await s.execute({ enabled: false });
    expect(res.code).toBe(200);
    expect(res.body).toEqual({ success: true, public_listing_enabled: false });
    expect(tables.profiles[0].public_listing_enabled).toBe(false);
  });

  it('no actualiza filas ajenas ni cuando el usuario no tiene perfil', async () => {
    const s = setup({ user: lawyerUser(), profiles: [{ id: OTHER, user_id: OTHER, public_listing_enabled: false }], path });
    const { res, tables } = await s.execute({ enabled: true, consent: true });
    expect(res.code).toBe(404);
    expect(tables.profiles[0].public_listing_enabled).toBe(false);
  });

  it('error de DB responde 500 y no reporta éxito', async () => {
    const s = setup({
      user: lawyerUser(),
      profiles: [{ id: USER, user_id: USER, public_listing_enabled: false }],
      updateError: new Error('db offline'),
      path,
    });
    const { res } = await s.execute({ enabled: true, consent: true });
    expect(res.code).toBe(500);
    expect(res.body.error).toBe('db offline');
  });
});

describe('POST /api/admin/lawyer-public-listing — admin estricto', () => {
  const path = '/api/admin/lawyer-public-listing';

  it('no-admin responde 403 sin escribir', async () => {
    const s = setup({
      user: lawyerUser(),
      profiles: [{ id: LAWYER, user_id: LAWYER, public_listing_enabled: false }],
      path,
    });
    const { res, writes } = await s.execute({ lawyerId: LAWYER, enabled: true });
    expect(res.code).toBe(403);
    expect(writes).toEqual([]);
  });

  it('admin rechaza lawyerId no UUID', async () => {
    const s = setup({
      user: lawyerUser('admin'),
      profiles: [{ id: LAWYER, user_id: LAWYER, public_listing_enabled: false }],
      path,
    });
    for (const lawyerId of ['not-a-uuid', '', null, undefined, `${LAWYER} extra`]) {
      const { res } = await s.execute({ lawyerId, enabled: true });
      expect(res.code).toBe(400);
    }
  });

  it('admin: perfil inexistente responde 404', async () => {
    const s = setup({
      user: lawyerUser('admin'),
      profiles: [{ id: OTHER, user_id: OTHER, public_listing_enabled: false }],
      path,
    });
    const { res } = await s.execute({ lawyerId: LAWYER, enabled: true });
    expect(res.code).toBe(404);
  });

  it('admin activa y retira el flag verificando la fila', async () => {
    const s = setup({
      user: lawyerUser('admin'),
      profiles: [{ id: LAWYER, user_id: LAWYER, public_listing_enabled: false }],
      path,
    });
    const on = await s.execute({ lawyerId: LAWYER, enabled: true });
    expect(on.res.code).toBe(200);
    expect(on.res.body).toEqual({ success: true, public_listing_enabled: true });
    expect(on.tables.profiles[0].public_listing_enabled).toBe(true);

    const off = await s.execute({ lawyerId: LAWYER, enabled: false });
    expect(off.res.code).toBe(200);
    expect(off.res.body).toEqual({ success: true, public_listing_enabled: false });
  });
});
