// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const id = n => `00000000-0000-4000-a000-${String(n).padStart(12, '0')}`;
const LAWYER = id(1), LAWYER_AUTH = id(2), APPOINTMENT = id(3), CLIENT_EMAIL = 'cliente@example.com';

const edgeSource = readFileSync(new URL('../../supabase/functions/send-manual-review/index.ts', import.meta.url), 'utf8');
const edgeAst = ts.createSourceFile('send-manual-review.ts', edgeSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const edgeWithoutImports = edgeAst.statements
  .filter(node => !ts.isImportDeclaration(node))
  .map(node => node.getText(edgeAst))
  .join('\n');
const edgeJs = ts.transpileModule(edgeWithoutImports, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
}).outputText;

function loadHandler({ profiles = [], appointments = [] }) {
  const state = {
    profiles: profiles.map(row => ({ ...row })),
    appointments: appointments.map(row => ({ ...row })),
    review_tokens: [],
    inserts: [],
  };
  const emailSend = vi.fn(async () => ({ data: { id: 'mail' } }));
  const createClient = vi.fn(() => ({
    from(table) {
      const filters = [];
      let operation = 'select';
      let values;
      let single = false;
      let limit = null;
      const query = {
        select() { return query; },
        eq(key, value) { filters.push(row => row[key] === value); return query; },
        in(key, list) { filters.push(row => list.includes(row[key])); return query; },
        or(expr) {
          const clauses = String(expr).split(',').map(part => {
            const match = /^(\w+)\.eq\.(.+)$/.exec(part.trim());
            return row => row[match[1]] === match[2];
          });
          filters.push(row => clauses.some(fn => fn(row)));
          return query;
        },
        order() { return query; },
        limit(value) { limit = value; return query; },
        maybeSingle() { single = true; return query; },
        insert(payload) { operation = 'insert'; values = payload; return query; },
        then(resolve, reject) {
          return Promise.resolve().then(() => {
            if (operation === 'insert') {
              state.inserts.push({ table, values });
              state[table] ??= [];
              state[table].push({ id: id(99), ...values });
              return { data: null, error: null };
            }
            let rows = (state[table] || []).filter(row => filters.every(fn => fn(row)));
            if (limit !== null) rows = rows.slice(0, limit);
            return { data: single ? (rows[0] ?? null) : rows, error: null };
          }).then(resolve, reject);
        },
      };
      return query;
    },
  }));
  let handler;
  class Resend {
    constructor() {
      this.emails = { send: emailSend };
    }
  }
  vm.runInNewContext(edgeJs, {
    serve: fn => { handler = fn; },
    createClient,
    Resend,
    Deno: { env: { get: () => 'mock-config' } },
    crypto: { randomUUID: () => 'review-token-123' },
    Response,
    Headers,
    console: { error() {}, log() {} },
  });
  async function execute(body) {
    const req = new Request('https://edge.example.test/send-manual-review', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const response = await handler(req);
    return { status: response.status, body: await response.json() };
  }
  return { execute, state, emailSend, createClient };
}

describe('send-manual-review — token de reseña con cita real', () => {
  it('usa lawyer_id y appointment_id reales y nunca el UUID cero', async () => {
    expect(edgeSource).not.toContain('00000000-0000-0000-0000-000000000000');
    const s = loadHandler({
      profiles: [{
        id: LAWYER,
        user_id: LAWYER_AUTH,
        first_name: 'Ana',
        last_name: 'Paz',
        display_name: 'Ana Paz',
      }],
      appointments: [{
        id: APPOINTMENT,
        email: CLIENT_EMAIL,
        name: 'Cliente',
        lawyer_id: LAWYER_AUTH,
        created_at: '2026-12-01T10:00:00.000Z',
      }],
    });

    const result = await s.execute({
      email: ' Cliente@Example.com ',
      lawyerName: 'Dra. Ana Paz',
      lawyerId: LAWYER,
    });

    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      success: true,
      email: CLIENT_EMAIL,
      lawyerId: LAWYER,
      appointmentId: APPOINTMENT,
    });
    expect(s.state.inserts).toHaveLength(1);
    expect(s.state.inserts[0].table).toBe('review_tokens');
    expect(s.state.inserts[0].values).toMatchObject({
      appointment_id: APPOINTMENT,
      lawyer_id: LAWYER,
      token: 'review-token-123',
      used: false,
    });
    expect(s.emailSend).toHaveBeenCalledTimes(1);
    expect(s.emailSend.mock.calls[0][0]).toMatchObject({
      to: CLIENT_EMAIL,
    });
  });

  it('sin cita del cliente para ese abogado responde 404 y no crea token ni envía email', async () => {
    const s = loadHandler({
      profiles: [{ id: LAWYER, user_id: LAWYER_AUTH, first_name: 'Ana', last_name: 'Paz' }],
      appointments: [],
    });

    const result = await s.execute({
      email: CLIENT_EMAIL,
      lawyerName: 'Dra. Ana Paz',
      lawyerId: LAWYER,
    });

    expect(result.status).toBe(404);
    expect(s.state.inserts).toEqual([]);
    expect(s.emailSend).not.toHaveBeenCalled();
  });

  it('sin lawyerId válido responde 400 antes de consultar o insertar', async () => {
    const s = loadHandler({ profiles: [], appointments: [] });

    const result = await s.execute({ email: CLIENT_EMAIL, lawyerName: 'Dra. Ana Paz' });

    expect(result.status).toBe(400);
    expect(s.createClient).not.toHaveBeenCalled();
    expect(s.state.inserts).toEqual([]);
    expect(s.emailSend).not.toHaveBeenCalled();
  });
});
