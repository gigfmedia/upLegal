// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { createAuthorization } from './auth/authorization.mjs';
import { createMercadoPagoTokenDiagnosticHandler } from './mercadopagoTokenDiagnostic.mjs';

const TOKEN = 'test_mp_access_token_do_not_log';
const URL_FIJA = 'https://api.mercadopago.com/users/me';
const ROUTE = '/api/admin/diagnostics/mercadopago-token';
const serverSource = readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
const serverAst = ts.createSourceFile('server.mjs', serverSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);

function findRouteCall(node) {
  if (
    ts.isCallExpression(node)
    && ts.isPropertyAccessExpression(node.expression)
    && node.expression.expression.getText(serverAst) === 'app'
    && node.arguments[0]?.text === ROUTE
  ) return node;
  let found = null;
  ts.forEachChild(node, (child) => {
    if (!found) found = findRouteCall(child);
  });
  return found;
}

const routeCall = findRouteCall(serverAst);
if (!routeCall) throw new Error(`No se encontró la registración de ${ROUTE}`);
const routeGuard = serverAst.statements.find(
  (node) => ts.isIfStatement(node) && node.thenStatement.getText(serverAst).includes(ROUTE),
);
if (!routeGuard) throw new Error(`No se encontró el guard de runtime Render para ${ROUTE}`);

function response() {
  return {
    code: null,
    body: null,
    status(code) {
      this.code = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

async function execute({ token = TOKEN, absent = false, fetchImpl, timeoutMs, request = {} } = {}) {
  const previous = process.env.MERCADOPAGO_ACCESS_TOKEN;
  if (absent) delete process.env.MERCADOPAGO_ACCESS_TOKEN;
  else process.env.MERCADOPAGO_ACCESS_TOKEN = token;

  try {
    const res = response();
    const handler = createMercadoPagoTokenDiagnosticHandler({ fetchImpl, timeoutMs });
    await handler(request, res);
    return res;
  } finally {
    if (previous === undefined) delete process.env.MERCADOPAGO_ACCESS_TOKEN;
    else process.env.MERCADOPAGO_ACCESS_TOKEN = previous;
  }
}

function providerResponse(status) {
  return {
    status,
    headers: new Headers({ 'x-provider-secret': 'must-not-leak' }),
    json: async () => ({ access_token: TOKEN, email: 'persona@example.invalid' }),
  };
}

async function withEnvToken(fn) {
  const previous = process.env.MERCADOPAGO_ACCESS_TOKEN;
  process.env.MERCADOPAGO_ACCESS_TOKEN = TOKEN;
  try {
    return await fn();
  } finally {
    if (previous === undefined) delete process.env.MERCADOPAGO_ACCESS_TOKEN;
    else process.env.MERCADOPAGO_ACCESS_TOKEN = previous;
  }
}

function setupRegisteredRoute(user) {
  const routes = new Map();
  const app = {
    get(path, ...handlers) {
      routes.set(`GET ${path}`, handlers);
    },
  };
  const supabase = {
    auth: {
      getUser: vi.fn(async (token) => (
        token === 'valid'
          ? { data: { user }, error: null }
          : { data: { user: null }, error: new Error('invalid') }
      )),
    },
  };
  const { requireAdmin } = createAuthorization({ supabase });
  const fetchImpl = vi.fn(async () => providerResponse(200));

  vm.runInNewContext(routeCall.getText(serverAst), {
    app,
    requireAdmin,
    createMercadoPagoTokenDiagnosticHandler,
    fetch: fetchImpl,
    console,
  });

  const handlers = routes.get(`GET ${ROUTE}`);
  async function execute(request) {
    const res = response();
    let index = 0;
    const next = async () => {
      const handler = handlers[index++];
      if (handler) await handler(request, res, next);
    };
    await next();
    return res;
  }

  return { execute, fetchImpl, supabase, handlers };
}

describe('diagnóstico temporal de MERCADOPAGO_ACCESS_TOKEN', () => {
  it('responde FAIL sin consultar si la variable está ausente', async () => {
    const fetchImpl = vi.fn();
    const res = await execute({ absent: true, fetchImpl });

    expect(fetchImpl).not.toHaveBeenCalled();
    expect(res.code).toBe(200);
    expect(res.body).toEqual({ result: 'FAIL', http_status: 0 });
  });

  it('responde FAIL sin consultar si la variable está vacía o en blanco', async () => {
    const fetchImpl = vi.fn();
    const res = await execute({ token: '   ', fetchImpl });

    expect(fetchImpl).not.toHaveBeenCalled();
    expect(res.body).toEqual({ result: 'FAIL', http_status: 0 });
  });

  it('responde PASS con 200 cuando Mercado Pago autentica el token', async () => {
    const fetchImpl = vi.fn(async () => providerResponse(200));
    const res = await execute({ fetchImpl });

    expect(res.code).toBe(200);
    expect(res.body).toEqual({ result: 'PASS', http_status: 200 });

    const [url, options] = fetchImpl.mock.calls[0];
    expect(url).toBe(URL_FIJA);
    expect(options.method).toBe('GET');
    expect(options.headers).toEqual({ Authorization: `Bearer ${TOKEN}` });
    expect(options.signal).toBeInstanceOf(AbortSignal);
  });

  it.each([401, 403, 500, 503])('responde FAIL con el código %s sin filtrar datos', async (status) => {
    const fetchImpl = vi.fn(async () => providerResponse(status));
    const res = await execute({ fetchImpl });

    expect(res.code).toBe(200);
    expect(res.body).toEqual({ result: 'FAIL', http_status: status });
    expect(Object.keys(res.body).sort()).toEqual(['http_status', 'result']);
    expect(JSON.stringify(res.body)).not.toContain(TOKEN);
    expect(JSON.stringify(res.body)).not.toContain('persona@example.invalid');
    expect(JSON.stringify(res.body)).not.toContain('must-not-leak');
  });

  it('responde FAIL con 0 ante timeout', async () => {
    const fetchImpl = vi.fn((_url, { signal }) => new Promise((_, reject) => {
      signal.addEventListener('abort', () => {
        reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      });
    }));

    const res = await execute({ fetchImpl, timeoutMs: 10 });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(res.body).toEqual({ result: 'FAIL', http_status: 0 });
  });

  it('ignora tokens y URLs enviados por el usuario', async () => {
    const fetchImpl = vi.fn(async () => providerResponse(200));
    const request = {
      query: { token: 'attacker-token', url: 'https://attacker.invalid' },
      body: { access_token: 'attacker-token', url: 'https://attacker.invalid' },
      headers: { authorization: 'Bearer attacker-token' },
    };

    const res = await execute({ fetchImpl, request });

    expect(res.body).toEqual({ result: 'PASS', http_status: 200 });
    const [url, options] = fetchImpl.mock.calls[0];
    expect(url).toBe(URL_FIJA);
    expect(options.headers).toEqual({ Authorization: `Bearer ${TOKEN}` });
    expect(JSON.stringify(options)).not.toContain('attacker-token');
    expect(JSON.stringify(options)).not.toContain('attacker.invalid');
  });

  it('solo registra la ruta en runtime Render fuera de previews de PR', () => {
    const runGuard = (env) => {
      const app = { get: vi.fn() };
      const requireAdmin = vi.fn();
      const factory = vi.fn();
      const fetchImpl = vi.fn();
      vm.runInNewContext(routeGuard.getText(serverAst), {
        process: { env },
        app,
        requireAdmin,
        createMercadoPagoTokenDiagnosticHandler: factory,
        fetch: fetchImpl,
        console,
      });
      return { appGet: app.get, requireAdmin, factory, fetchImpl };
    };

    expect(runGuard({}).appGet).not.toHaveBeenCalled();
    expect(runGuard({ RENDER: 'false' }).appGet).not.toHaveBeenCalled();
    expect(runGuard({ RENDER: 'true', IS_PULL_REQUEST: 'true' }).appGet).not.toHaveBeenCalled();

    const enabled = runGuard({ RENDER: 'true', IS_PULL_REQUEST: 'false' });
    expect(enabled.appGet).toHaveBeenCalledTimes(1);
    const [path, authHandler, routeHandler] = enabled.appGet.mock.calls[0];
    expect(path).toBe(ROUTE);
    expect(authHandler).toBe(enabled.requireAdmin);
    expect(typeof routeHandler).toBe('function');
  });

  it('la ruta real usa requireAdmin y el handler de diagnóstico', () => {
    expect(serverSource).toContain(
      "import { createMercadoPagoTokenDiagnosticHandler } from './server/mercadopagoTokenDiagnostic.mjs';",
    );

    const start = serverSource.indexOf(`'${ROUTE}'`);
    expect(start).toBeGreaterThan(-1);
    const registration = serverSource.slice(start, start + 400);
    expect(registration).toContain('requireAdmin');
    expect(registration).toContain('createMercadoPagoTokenDiagnosticHandler');
    expect(registration).toContain('fetchImpl: fetch');
  });

  it('sin Authorization responde 401 y no consulta Mercado Pago', async () => {
    const route = setupRegisteredRoute({ id: 'u1', app_metadata: { role: 'admin' } });
    const res = await route.execute({ headers: {} });

    expect(res.code).toBe(401);
    expect(res.body).toEqual({ error: 'Token Bearer requerido' });
    expect(route.supabase.auth.getUser).not.toHaveBeenCalled();
    expect(route.fetchImpl).not.toHaveBeenCalled();
  });

  it('con Bearer inválido responde 401 y no consulta Mercado Pago', async () => {
    const route = setupRegisteredRoute({ id: 'u1', app_metadata: { role: 'admin' } });
    const res = await route.execute({ headers: { authorization: 'Bearer invalid' } });

    expect(res.code).toBe(401);
    expect(res.body).toEqual({ error: 'Token inválido o expirado' });
    expect(route.fetchImpl).not.toHaveBeenCalled();
  });

  it('con usuario válido sin rol admin responde 403 y no consulta Mercado Pago', async () => {
    const route = setupRegisteredRoute({
      id: 'u1',
      app_metadata: {},
      user_metadata: { role: 'admin', is_admin: true },
      role: 'admin',
    });

    const res = await withEnvToken(() => route.execute({
      headers: { authorization: 'Bearer valid' },
    }));

    expect(res.code).toBe(403);
    expect(res.body).toEqual({ error: 'Se requieren permisos de administrador' });
    expect(route.fetchImpl).not.toHaveBeenCalled();
  });

  it.each(['admin', 'superadmin'])('permite ejecutar a un %s autenticado', async (role) => {
    const route = setupRegisteredRoute({ id: 'u1', app_metadata: { role } });

    const res = await withEnvToken(() => route.execute({
      headers: { authorization: 'Bearer valid' },
    }));

    expect(res.code).toBe(200);
    expect(res.body).toEqual({ result: 'PASS', http_status: 200 });
    expect(route.fetchImpl).toHaveBeenCalledTimes(1);
    expect(route.fetchImpl.mock.calls[0][1].headers).toEqual({ Authorization: `Bearer ${TOKEN}` });
  });
});
