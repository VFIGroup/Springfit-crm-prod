/**
 * Minimal Meta Graph API client (plain fetch, no SDK).
 *
 * Every call carries `appsecret_proof`, so the calls keep working if "Require App Secret" is
 * switched on in the Meta app (recommended: a leaked token alone is then useless).
 */
import { createHmac } from 'node:crypto';
import { config } from '#config/env.js';

const GRAPH_ORIGIN = 'https://graph.facebook.com';
const TIMEOUT_MS = 15_000;

export class MetaGraphError extends Error {
  constructor(message, { status = null, code = null, subcode = null, cause } = {}) {
    super(message, { cause });
    this.name = 'MetaGraphError';
    this.status = status;
    this.code = code;
    this.subcode = subcode;
  }

  /** Meta couldn't be reached at all (network error, timeout). */
  get isNetworkError() {
    return this.status === null;
  }

  /** The token is invalid, expired or revoked. */
  get isTokenError() {
    return this.code === 190;
  }

  /** The token works but lacks a permission for this object. */
  get isPermissionError() {
    return this.code === 10 || (this.code >= 200 && this.code <= 299);
  }
}

function authParams(token, proof) {
  const params = { access_token: token };
  if (proof) params.appsecret_proof = createHmac('sha256', config.meta.appSecret).update(token).digest('hex');
  return params;
}

async function send(url, init) {
  let response;
  try {
    response = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (error) {
    const reason = error.name === 'TimeoutError' ? 'timed out' : error.message;
    throw new MetaGraphError(`Could not reach Meta (${reason})`, { cause: error });
  }

  const body = await response.json().catch(() => null);
  if (!response.ok || body?.error) {
    const details = body?.error ?? {};
    throw new MetaGraphError(details.message ?? `Meta answered HTTP ${response.status}`, {
      status: response.status,
      code: details.code ?? null,
      subcode: details.error_subcode ?? null,
    });
  }
  return body ?? {};
}

const urlFor = (path) => new URL(`${GRAPH_ORIGIN}/${config.meta.graphVersion}/${path}`);

/**
 * @param {string} path      e.g. "1234567890" or "1234567890/leadgen_forms"
 * @param {object} options
 * @param {string} [options.token]   defaults to META_ACCESS_TOKEN
 * @param {object} [options.params]  query parameters (fields, limit…)
 * @param {boolean} [options.proof]  send appsecret_proof (default true; off for app tokens)
 */
export function graphGet(path, { token = config.meta.accessToken, params = {}, proof = true } = {}) {
  const url = urlFor(path);
  url.search = new URLSearchParams({ ...params, ...authParams(token, proof) }).toString();
  return send(url, { method: 'GET' });
}

export function graphPost(path, { token = config.meta.accessToken, params = {}, proof = true } = {}) {
  return send(urlFor(path), {
    method: 'POST',
    body: new URLSearchParams({ ...params, ...authParams(token, proof) }),
  });
}

/** Every item of a paged list, following Meta's `paging.next` links. */
export async function* graphList(path, options = {}) {
  const { token = config.meta.accessToken, proof = true } = options;
  let page = await graphGet(path, options);
  while (true) {
    yield* page.data ?? [];
    if (!page.paging?.next) return;
    const next = new URL(page.paging.next);
    // Only ever send the token back to Meta.
    if (next.origin !== GRAPH_ORIGIN) return;
    for (const [key, value] of Object.entries(authParams(token, proof))) next.searchParams.set(key, value);
    page = await send(next, { method: 'GET' });
  }
}
