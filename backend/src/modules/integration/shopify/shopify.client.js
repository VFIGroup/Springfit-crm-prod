/**
 * Shopify Admin API for one store: an access token from the store's private app (client
 * credentials grant: client id + secret -> a token for about 24 hours, kept in memory only),
 * and GraphQL calls that wait out Shopify's rate limit. Tokens and secrets are never logged.
 */
import { config } from '#config/env.js';
import { logger } from '#config/logger.js';

const TIMEOUT_MS = 20_000;
const MAX_TRIES = 5;
const tokens = new Map(); // domain -> { token, scopes, expiresAt }

export class ShopifyError extends Error {
  constructor(code, message, { retryable = true, status = null } = {}) {
    super(message);
    this.code = code;
    this.retryable = retryable;
    this.status = status;
  }
}

/** The store's settings from SHOPIFY_STORES, or null for a store we don't know. */
export function storeFor(domain) {
  const key = String(domain ?? '')
    .trim()
    .toLowerCase();
  return config.shopify.stores.find((store) => store.domain === key) ?? null;
}

const shopUrl = (store, path) =>
  config.shopify.apiOrigin
    ? `${config.shopify.apiOrigin}/${store.domain}${path}`
    : `https://${store.domain}${path}`;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function post(url, init) {
  try {
    return await fetch(url, { method: 'POST', signal: AbortSignal.timeout(TIMEOUT_MS), ...init });
  } catch (error) {
    throw new ShopifyError(
      'NETWORK',
      `Could not reach Shopify (${error.name === 'TimeoutError' ? 'timed out' : error.message})`,
    );
  }
}

/** A valid access token for the store (fetched again an hour before it runs out). */
export async function accessToken(store) {
  const cached = tokens.get(store.domain);
  if (cached && cached.expiresAt > Date.now()) return cached;

  const res = await post(shopUrl(store, '/admin/oauth/access_token'), {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: store.clientId,
      client_secret: store.clientSecret,
    }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.access_token) {
    // Shopify's error text names the problem (wrong secret, app not installed); it has no secrets.
    const reason = String(body.error_description ?? body.error ?? body.errors ?? `HTTP ${res.status}`).slice(
      0,
      200,
    );
    throw new ShopifyError('AUTH_FAILED', `${store.domain}: could not get an access token: ${reason}`, {
      retryable: res.status >= 500 || res.status === 429,
      status: res.status,
    });
  }
  const lifetimeMs = Math.max(Number(body.expires_in) || 86_399, 120) * 1000;
  const entry = {
    token: body.access_token,
    scopes: String(body.scope ?? '')
      .split(',')
      .map((scope) => scope.trim())
      .filter(Boolean),
    expiresAt: Date.now() + Math.max(lifetimeMs - 60 * 60 * 1000, lifetimeMs / 2),
  };
  tokens.set(store.domain, entry);
  return entry;
}

/** Forget cached tokens (tests, or after Shopify refuses one). */
export function forgetTokens(domain) {
  if (domain) tokens.delete(domain);
  else tokens.clear();
}

/**
 * Runs a GraphQL query against the store's Admin API and returns `data`. Throttling and server
 * errors are retried with a wait; a refused token is fetched again once.
 */
export async function shopifyGraphql(store, query, variables = {}, { withErrors = false } = {}) {
  let renewed = false;
  for (let attempt = 1; ; attempt += 1) {
    const { token } = await accessToken(store);
    const res = await post(shopUrl(store, `/admin/api/${config.shopify.apiVersion}/graphql.json`), {
      headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': token },
      body: JSON.stringify({ query, variables }),
    });

    if (res.status === 401 && !renewed) {
      forgetTokens(store.domain);
      renewed = true;
      continue;
    }
    if ((res.status === 429 || res.status >= 500) && attempt < MAX_TRIES) {
      const waitMs = Number(res.headers.get('retry-after')) * 1000 || 2000 * attempt;
      await sleep(waitMs);
      continue;
    }
    const body = await res.json().catch(() => null);
    if (!res.ok || !body) {
      throw new ShopifyError('API_ERROR', `${store.domain}: Shopify answered HTTP ${res.status}`, {
        retryable: res.status >= 500 || res.status === 429,
        status: res.status,
      });
    }

    const errors = Array.isArray(body.errors)
      ? body.errors
      : body.errors
        ? [{ message: String(body.errors) }]
        : [];
    const throttled = errors.some((error) => error.extensions?.code === 'THROTTLED');
    if (throttled && attempt < MAX_TRIES) {
      const cost = body.extensions?.cost;
      const needed = (cost?.requestedQueryCost ?? 100) - (cost?.throttleStatus?.currentlyAvailable ?? 0);
      const rate = cost?.throttleStatus?.restoreRate || 50;
      await sleep(Math.min(Math.max((needed / rate) * 1000, 1000), 30_000));
      continue;
    }
    if (errors.length > 0 && !body.data) {
      const access = errors.some((error) => error.extensions?.code === 'ACCESS_DENIED');
      throw new ShopifyError(
        access ? 'ACCESS_DENIED' : 'GRAPHQL_ERROR',
        `${store.domain}: ${errors
          .map((error) => error.message)
          .join('; ')
          .slice(0, 300)}`,
        { retryable: throttled },
      );
    }
    if (withErrors) return { data: body.data, errors };
    if (errors.length > 0) {
      // Partial data: usually a protected field the app may not read. Say so once per call.
      logger.warn(
        { store: store.domain },
        `Shopify: ${errors
          .map((error) => error.message)
          .join('; ')
          .slice(0, 300)}`,
      );
    }
    return body.data;
  }
}
