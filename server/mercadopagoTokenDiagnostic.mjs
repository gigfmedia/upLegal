const MERCADOPAGO_USERS_ME_URL = 'https://api.mercadopago.com/users/me';
const DEFAULT_TIMEOUT_MS = 5000;

function fail(res) {
  return res.status(200).json({ result: 'FAIL', http_status: 0 });
}

export function createMercadoPagoTokenDiagnosticHandler({
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  accessToken = () => process.env.MERCADOPAGO_ACCESS_TOKEN,
} = {}) {
  if (typeof fetchImpl !== 'function') {
    throw new TypeError('fetchImpl must be a function');
  }

  const effectiveTimeout =
    Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_TIMEOUT_MS;

  return async function mercadoPagoTokenDiagnosticHandler(_req, res) {
    let token;
    try {
      token = accessToken();
    } catch {
      return fail(res);
    }

    if (typeof token !== 'string' || token.trim() === '') {
      return fail(res);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), effectiveTimeout);

    try {
      const response = await fetchImpl(MERCADOPAGO_USERS_ME_URL, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token.trim()}` },
        signal: controller.signal,
      });
      const status = Number.isInteger(response?.status) ? response.status : 0;
      return res.status(200).json({
        result: status === 200 ? 'PASS' : 'FAIL',
        http_status: status,
      });
    } catch {
      return fail(res);
    } finally {
      clearTimeout(timer);
    }
  };
}
