// @vitest-environment node
// H5 — tests directos de POST /api/profile/role (onboarding de rol).
// Reutiliza el patrón existente: registra el handler real desde server.mjs
// (AST + vm, sin levantar el servidor) con supabase mockeado en memoria.
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { createAuthorization, isPlatformAdmin } from './authorization.mjs';

const id = n => `00000000-0000-4000-a000-${String(n).padStart(12, '0')}`;
const USER = id(1), OTHER = id(2);

// Misma semántica que el helper de server.mjs (se inyecta al contexto vm).
const safeTrim = (value) => {
  if (typeof value !== 'string') return value ?? null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

function fixture({ user, profiles, readError, onUpdate, insertError, onInsert }) {
  const tables = { profiles: profiles.map(p => ({ ...p })) };
  const writes = [];
  const supabase = {
    auth: {
      getUser: vi.fn(async token =>
        token === 'valid'
          ? { data: { user }, error: null }
          : { data: { user: null }, error: new Error('Invalid token') }),
    },
    from: vi.fn(table => {
      const filters = [];
      let operation, values, selected = false;
      const builder = {
        select() { selected = true; return builder; },
        eq(key, value) { filters.push(row => row[key] === value); return builder; },
        is(key, value) { filters.push(row => row[key] === value); return builder; },
        // Soporta el OR de la lectura H3: id.eq.X,user_id.eq.X
        or(expr) {
          const clauses = String(expr).split(',').map(part => {
            const m = /^(\w+)\.eq\.(.+)$/.exec(part.trim());
            return row => row[m[1]] === m[2];
          });
          filters.push(row => clauses.some(fn => fn(row)));
          return builder;
        },
        update(payload) { operation = 'update'; values = payload; return builder; },
        insert(payload) { operation = 'insert'; values = payload; return builder; },
        maybeSingle() { return builder; },
        then(resolve, reject) {
          if (readError && !operation) {
            return Promise.resolve({ data: null, error: readError }).then(resolve, reject);
          }
          if (operation === 'update' && onUpdate) onUpdate(tables);
          let rows = (tables[table] || []).filter(row => filters.every(fn => fn(row)));
          if (operation === 'update') {
            writes.push({ table, operation, values });
            rows = rows.map(row => ({ ...row, ...values }));
            tables[table] = tables[table].map(row =>
              filters.every(fn => fn(row)) ? { ...row, ...values } : row);
          }
          if (operation === 'insert') {
            if (onInsert) onInsert(tables);
            if (insertError) {
              return Promise.resolve({ data: null, error: insertError }).then(resolve, reject);
            }
            writes.push({ table, operation, values });
            tables[table].push({ ...values });
            rows = [{ ...values }];
          }
          const data = operation && selected ? rows : (rows[0] || null);
          return Promise.resolve({ data, error: null }).then(resolve, reject);
        },
      };
      return builder;
    }),
  };
  return { supabase, tables, writes };
}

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

function setup({ user, profiles, readError, onUpdate, insertError, onInsert, path = '/api/profile/role' }) {
  const f = fixture({ user, profiles, readError, onUpdate, insertError, onInsert });
  const auth = createAuthorization(f);
  const routes = loadRoute(path, { ...f, ...auth, isPlatformAdmin, safeTrim });
  async function execute(body, authorization = 'Bearer valid') {
    const res = { code: 200, body: undefined, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
    // 'NO_HEADER' simula ausencia total del header (sin default del parámetro).
    const req = { headers: authorization === 'NO_HEADER' ? {} : { authorization }, body };
    const handlers = routes.get(`POST ${path}`);
    expect(handlers, 'route').toBeDefined();
    const dispatch = async i => handlers[i]?.(req, res, () => dispatch(i + 1));
    await dispatch(0);
    return { res, tables: f.tables, writes: f.writes, supabase: f.supabase };
  }
  return { ...f, execute };
}

const baseUser = (overrides = {}) => ({
  id: USER,
  email: 'Nuevo@Gmail.com',
  app_metadata: {},
  user_metadata: { name: 'Nuevo Usuario' },
  ...overrides,
});

describe('POST /api/profile/role — autorización', () => {
  it('sin token o inválido: 401 sin tocar DB', async () => {
    const s = setup({ user: baseUser(), profiles: [] });
    for (const authorization of ['NO_HEADER', 'Bearer invalid', 'Basic valid']) {
      const { res, supabase } = await s.execute({ role: 'client' }, authorization);
      expect(res.code).toBe(401);
    }
    expect(s.supabase.from).not.toHaveBeenCalled();
  });

  it('usa exclusivamente el usuario autenticado: ignora IDs del cliente', async () => {
    const s = setup({ user: baseUser(), profiles: [] });
    // El body no tiene campo de ID; aunque se envíe uno extra, se ignora.
    const { res, tables } = await s.execute({ role: 'client', userId: OTHER, id: OTHER });
    expect(res.code).toBe(200);
    expect(res.body).toMatchObject({ success: true, role: 'client' });
    expect(tables.profiles).toHaveLength(1);
    expect(tables.profiles[0]).toMatchObject({ id: USER, user_id: USER });
  });

  it('administrador por app_metadata: 403 sin leer ni escribir perfiles', async () => {
    const s = setup({
      user: baseUser({ app_metadata: { role: 'admin' } }),
      profiles: [{ id: USER, user_id: USER, role: null }],
    });
    const { res, supabase, writes } = await s.execute({ role: 'client' });
    expect(res.code).toBe(403);
    expect(supabase.from).not.toHaveBeenCalled();
    expect(writes).toEqual([]);
  });

  it('perfil con rol admin legacy: 403 sin modificar', async () => {
    const s = setup({
      user: baseUser(),
      profiles: [{ id: USER, user_id: USER, role: 'admin' }],
    });
    const { res, tables, writes } = await s.execute({ role: 'client' });
    expect(res.code).toBe(403);
    expect(tables.profiles[0].role).toBe('admin');
    expect(writes).toEqual([]);
  });
});

describe('POST /api/profile/role — validación y persistencia', () => {
  it('rol inválido o ausente: 400 (nunca admin/superadmin/user)', async () => {
    const s = setup({ user: baseUser(), profiles: [] });
    for (const role of ['admin', 'superadmin', 'user', '', null, undefined, 'LAWYER', ' lawyer ']) {
      const { res } = await s.execute({ role });
      expect(res.code, String(role)).toBe(400);
    }
    expect(s.tables.profiles).toEqual([]);
  });

  it.each(['lawyer', 'company'])('rol sensible consolidado (%s): 200 idempotente sin sobrescribir', async (current) => {
    const opposite = current === 'lawyer' ? 'client' : 'lawyer';
    const s = setup({
      user: baseUser(),
      profiles: [{
        id: USER, user_id: USER, role: current, verified: true,
        terms_accepted_at: '2026-10-06T00:00:00.000Z',
        privacy_acknowledged_at: '2026-10-06T00:00:00.000Z',
      }],
    });
    const { res, tables, writes } = await s.execute({ role: opposite });
    expect(res.code).toBe(200);
    expect(res.body).toMatchObject({ success: true, already: true, role: current });
    expect(tables.profiles[0].role).toBe(current);
    expect(writes).toEqual([]);
  });

  it('client existente (con o sin historial) + eleccion lawyer: se honra la eleccion explicita', async () => {
    for (const history of [true, false]) {
      const s = setup({
        user: baseUser(),
        profiles: [{
          id: USER, user_id: USER, role: 'client', display_name: 'nuevo',
          ...(history
            ? {
                terms_accepted_at: '2026-10-06T00:00:00.000Z',
                privacy_acknowledged_at: '2026-10-06T00:00:00.000Z',
              }
            : {}),
        }],
      });
      const { res, tables, writes } = await s.execute({ role: 'lawyer' });
      expect(res.code).toBe(200);
      expect(res.body).toMatchObject({ success: true, role: 'lawyer' });
      expect(res.body.already).toBeUndefined();
      expect(tables.profiles[0]).toMatchObject({ role: 'lawyer', display_name: 'nuevo' });
      expect(writes).toHaveLength(1);
      expect(Object.keys(writes[0].values).sort()).toEqual(['role', 'updated_at']);
    }
  });

  it('default del trigger + mismo valor client: idempotente sin escribir', async () => {
    const s = setup({
      user: baseUser(),
      profiles: [{ id: USER, user_id: USER, role: 'client' }],
    });
    const { res, writes } = await s.execute({ role: 'client' });
    expect(res.code).toBe(200);
    expect(res.body).toMatchObject({ success: true, already: true, role: 'client' });
    expect(writes).toEqual([]);
  });

  it('error de lectura: 500 sin escribir', async () => {
    const s = setup({
      user: baseUser(),
      profiles: [{ id: USER, user_id: USER, role: null }],
      readError: new Error('db offline'),
    });
    const { res, writes } = await s.execute({ role: 'client' });
    expect(res.code).toBe(500);
    expect(res.body).toMatchObject({ error: 'No se pudo leer tu perfil. Intenta nuevamente.' });
    expect(writes).toEqual([]);
  });

  it('perfil legacy sin rol: actualiza SOLO role sin tocar verificación', async () => {
    const s = setup({
      user: baseUser(),
      profiles: [{
        id: USER, user_id: USER, role: null, display_name: 'Ya Existente',
        verified: false, pjud_verified: false, available_for_hire: true,
      }],
    });
    const { res, tables, writes } = await s.execute({ role: 'lawyer' });
    expect(res.code).toBe(200);
    expect(res.body).toMatchObject({ success: true, role: 'lawyer' });
    expect(tables.profiles[0]).toMatchObject({
      role: 'lawyer',
      display_name: 'Ya Existente',
      verified: false,
      pjud_verified: false,
      available_for_hire: true,
    });
    expect(writes).toHaveLength(1);
    expect(Object.keys(writes[0].values).sort()).toEqual(['role', 'updated_at']);
  });

  it('H3: encuentra por user_id aunque id difiera; actualiza por PK sin duplicar', async () => {
    const s = setup({
      user: baseUser(),
      profiles: [{ id: OTHER, user_id: USER, role: null }],
    });
    const { res, tables } = await s.execute({ role: 'client' });
    expect(res.code).toBe(200);
    expect(tables.profiles).toHaveLength(1);
    expect(tables.profiles[0]).toMatchObject({ id: OTHER, user_id: USER, role: 'client' });
  });

  it('sin fila: inserta mínima con datos de Google, sin verificación', async () => {
    const s = setup({ user: baseUser(), profiles: [] });
    const { res, tables } = await s.execute({ role: 'lawyer' });
    expect(res.code).toBe(200);
    expect(res.body).toMatchObject({ success: true, role: 'lawyer' });
    expect(tables.profiles).toHaveLength(1);
    const row = tables.profiles[0];
    expect(row).toMatchObject({
      id: USER,
      user_id: USER,
      email: 'nuevo@gmail.com',
      display_name: 'Nuevo Usuario',
      role: 'lawyer',
      has_used_free_consultation: false,
    });
    expect(row).not.toHaveProperty('verified');
    expect(row).not.toHaveProperty('pjud_verified');
    expect(row.rut ?? null).toBeNull();
  });

  it('concurrencia: si el rol cambió antes del UPDATE condicional responde 409 sin sobrescribir', async () => {
    const s = setup({
      user: baseUser(),
      profiles: [{ id: USER, user_id: USER, role: 'client' }],
      onUpdate: tables => { tables.profiles[0].role = 'lawyer'; },
    });
    const { res, tables } = await s.execute({ role: 'lawyer' });
    expect(res.code).toBe(409);
    expect(res.body.code).toBe('ROLE_CONFLICT');
    expect(tables.profiles[0].role).toBe('lawyer');
  });

  it('concurrencia: carrera de INSERT 23505 con mismo rol responde idempotente', async () => {
    const s = setup({
      user: baseUser(),
      profiles: [],
      insertError: { code: '23505' },
      onInsert: tables => { tables.profiles.push({ id: USER, user_id: USER, role: 'lawyer' }); },
    });
    const { res, tables } = await s.execute({ role: 'lawyer' });
    expect(res.code).toBe(200);
    expect(res.body).toMatchObject({ success: true, already: true, role: 'lawyer' });
    expect(tables.profiles).toHaveLength(1);
  });

  it('concurrencia: carrera de INSERT 23505 con rol distinto responde 409', async () => {
    const s = setup({
      user: baseUser(),
      profiles: [],
      insertError: { code: '23505' },
      onInsert: tables => { tables.profiles.push({ id: USER, user_id: USER, role: 'company' }); },
    });
    const { res, tables } = await s.execute({ role: 'lawyer' });
    expect(res.code).toBe(409);
    expect(res.body.code).toBe('ROLE_CONFLICT');
    expect(tables.profiles[0].role).toBe('company');
  });
});

describe('POST /api/profile/company-role — concurrencia', () => {
  it('actualiza a company con nombres solo si el rol previo no cambió', async () => {
    const s = setup({
      user: baseUser(),
      profiles: [{ id: USER, user_id: USER, role: 'client', display_name: 'Antiguo' }],
      path: '/api/profile/company-role',
    });
    const { res, tables } = await s.execute({
      first_name: 'Ana',
      last_name: 'Empresa',
      display_name: 'Ana Empresa',
    });
    expect(res.code).toBe(200);
    expect(res.body).toMatchObject({ success: true, role: 'company' });
    expect(tables.profiles[0]).toMatchObject({
      role: 'company',
      first_name: 'Ana',
      last_name: 'Empresa',
      display_name: 'Ana Empresa',
    });
  });

  it('permite limpiar el apellido con string vacío (no queda atrapado por safeTrim)', async () => {
    const s = setup({
      user: baseUser(),
      profiles: [{
        id: USER, user_id: USER, role: 'client',
        first_name: 'Ana', last_name: 'Pérez', display_name: 'Ana Pérez',
      }],
      path: '/api/profile/company-role',
    });
    const { res, tables } = await s.execute({ last_name: '' });
    expect(res.code).toBe(200);
    expect(tables.profiles[0]).toMatchObject({
      role: 'company',
      first_name: 'Ana',
      last_name: '',
      display_name: 'Ana',
    });
  });

  it('no degrada lawyer a company', async () => {
    const s = setup({
      user: baseUser(),
      profiles: [{ id: USER, user_id: USER, role: 'lawyer' }],
      path: '/api/profile/company-role',
    });
    const { res, tables, writes } = await s.execute({ display_name: 'Empresa' });
    expect(res.code).toBe(409);
    expect(tables.profiles[0].role).toBe('lawyer');
    expect(writes).toEqual([]);
  });

  it('concurrencia: si otro flujo cambió el rol antes del UPDATE responde 409 sin sobrescribir', async () => {
    const s = setup({
      user: baseUser(),
      profiles: [{ id: USER, user_id: USER, role: 'client', display_name: 'Antiguo' }],
      onUpdate: tables => { tables.profiles[0].role = 'lawyer'; },
      path: '/api/profile/company-role',
    });
    const { res, tables } = await s.execute({ display_name: 'Empresa' });
    expect(res.code).toBe(409);
    expect(res.body.code).toBe('ROLE_CONFLICT');
    expect(tables.profiles[0]).toMatchObject({ role: 'lawyer', display_name: 'Antiguo' });
  });

  it('concurrencia: carrera de INSERT 23505 responde 409 sin duplicar', async () => {
    const s = setup({
      user: baseUser(),
      profiles: [],
      insertError: { code: '23505' },
      onInsert: tables => { tables.profiles.push({ id: USER, user_id: USER, role: 'company' }); },
      path: '/api/profile/company-role',
    });
    const { res, tables } = await s.execute({ display_name: 'Empresa' });
    expect(res.code).toBe(409);
    expect(res.body.code).toBe('ROLE_CONFLICT');
    expect(tables.profiles).toHaveLength(1);
  });
});
