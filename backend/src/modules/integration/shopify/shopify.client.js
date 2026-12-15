/**
 * Shopify Admin API for one store, and GraphQL calls that wait out Shopify's rate limit.
 *
 * The access token comes one of two ways:
 *   - Client credentials (most stores): the app is in the store's own Dev Dashboard organization,
 *     so client id + secret give a token for about 24 hours, kept in memory only.
 *   - Install link (shopify.oauth.js): the app is in another organization. The token saved at
 *     install lasts an hour and is renewed with the saved refresh token; both are kept encrypted
 *     on the store's ShopifyStoreState.
 * Tokens and secrets are never logged.
 */
import { config } from '#config/env.js';
import { logger } from '#config/logger.js';
import { decryptField, encryptField } from '#utils/field-encryption.js';
import { ShopifyStoreState } from './shopify.models.js';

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

export const shopUrl = (store, path) =>
  config.shopify.apiOrigin
    ? `${config.shopify.apiOrigin}/${store.domain}${path}`
    : `https://${store.domain}${path}`;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function post(url, init) {
  try {
    return await fetch(url, { method: 'POST', signal: AbortSignal.timeout(TIMEOUT_MS), ...init });
  } catch (error) {
    throw new ShopifyError(
      'NETWORK',
      `Could not reach Shopify (${error.name === 'TimeoutError' ? 'timed out' : error.message})`,
    );
  }
}

const splitScopes = (scope) =>
  String(scope ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

const RENEW_EARLY_MS = 5 * 60 * 1000;

/**
 * Saves the tokens Shopify gave for an install-link store (encrypted) and returns the access
 * token. Without `expires_in` the token doesn't expire.
 */
export async function saveLinkedTokens(store, body, { installed = false } = {}) {
  const now = Date.now();
  const accessExpiresAt = body.expires_in ? new Date(now + Number(body.expires_in) * 1000) : null;
  const scopes = splitScopes(body.scope);
  const oauth = {
    accessEnc: encryptField(body.access_token),
    accessExpiresAt,
    refreshEnc: body.refresh_token ? encryptField(body.refresh_token) : null,
    refreshExpiresAt: body.refresh_token_expires_in
      ? new Date(now + Number(body.refresh_token_expires_in) * 1000)
      : null,
    scopes,
  };
  // A new install replaces the whole record; a renewal updates it and keeps the install date.
  const set = installed
    ? { oauth: { ...oauth, installedAt: new Date(now) }, lastError: null }
    : Object.fromEntries(Object.entries(oauth).map(([key, value]) => [`oauth.${key}`, value]));
  await ShopifyStoreState.updateOne({ store: store.domain }, { $set: set }, { upsert: true });
  const entry = {
    token: body.access_token,
    scopes,
    expiresAt: accessExpiresAt ? accessExpiresAt.getTime() - RENEW_EARLY_MS : Infinity,
    linked: true,
  };
  tokens.set(store.domain, entry);
  return entry;
}

async function renewLinkedToken(store, oauth) {
  const res = await post(shopUrl(store, '/admin/oauth/access_token'), {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({
      client_id: store.clientId,
      client_secret: store.clientSecret,
      grant_type: 'refresh_token',
      refresh_token: decryptField(oauth.refreshEnc),
    }),
  });
  const body = await res.json().catch(() => ({}));
  if (res.ok && body.access_token) return saveLinkedTokens(store, body);
  if (res.status === 400 || res.status === 401) {
    // The renewal token ran out or the app was removed: the install link has to be opened again.
    await ShopifyStoreState.updateOne({ store: store.domain }, { $set: { oauth: null } });
    throw new ShopifyError(
      'AUTH_FAILED',
      `${store.domain}: the install-link access has ended; open the app's install link again`,
      { retryable: false, status: res.status },
    );
  }
  throw new ShopifyError(
    'AUTH_FAILED',
    `${store.domain}: could not renew the access token (HTTP ${res.status})`,
    {
      retryable: true,
      status: res.status,
    },
  );
}

const renewing = new Map(); // domain -> promise: one renewal at a time (each renewal rotates the token)

async function linkedToken(store, oauth) {
  const expiresAt = oauth.accessExpiresAt
    ? new Date(oauth.accessExpiresAt).getTime() - RENEW_EARLY_MS
    : Infinity;
  if (expiresAt > Date.now()) {
    const entry = {
      token: decryptField(oauth.accessEnc),
      scopes: oauth.scopes ?? [],
      expiresAt,
      linked: true,
    };
    tokens.set(store.domain, entry);
    return entry;
  }
  if (!oauth.refreshEnc) {
    throw new ShopifyError(
      'AUTH_FAILED',
      `${store.domain}: the access token ran out; open the install link again`,
      {
        retryable: false,
      },
    );
  }
  if (!renewing.has(store.domain)) {
    renewing.set(
      store.domain,
      renewLinkedToken(store, oauth).finally(() => renewing.delete(store.domain)),
    );
  }
  return renewing.get(store.domain);
}

/**
 * A valid access token for the store: the install-link token if the store has one, otherwise
 * one from the client credentials grant (fetched again an hour before it runs out).
 */
export async function accessToken(store) {
  const cached = tokens.get(store.domain);
  if (cached && cached.expiresAt > Date.now()) return cached;

  const state = await ShopifyStoreState.findOne({ store: store.domain }).select('oauth').lean();
  if (state?.oauth?.accessEnc) return linkedToken(store, state.oauth);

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
    scopes: splitScopes(body.scope),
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
