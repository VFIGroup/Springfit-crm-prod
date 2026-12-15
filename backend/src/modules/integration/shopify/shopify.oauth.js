/**
 * Connecting a store by an install link (authorization code grant), for a store whose app had to
 * be made in another Dev Dashboard organization ("custom distribution"), so the client credentials
 * grant doesn't work for it.
 *
 *   1. Someone with admin access opens the app's install link and approves it in Shopify.
 *   2. Shopify opens the App URL, GET /api/v1/webhooks/shopify/install?shop=…&hmac=…&timestamp=…
 *      We check the signature and send the browser to Shopify's approval page with a one-time
 *      `state`.
 *   3. Shopify sends the browser back to GET /api/v1/webhooks/shopify/callback?code=…&state=…&hmac=…
 *      We check the signature and the state, swap the code for an access token and a refresh token
 *      (`expiring=1`), and save both encrypted (shopify.client.js renews the access token).
 *
 * Both URLs are signed by Shopify with the app's client secret: an HMAC-SHA256 (hex) of the other
 * query parameters, sorted, as `key=value` joined by `&`.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { config } from '#config/env.js';
import { logger } from '#config/logger.js';
import { ApiError } from '#utils/api-error.js';
import { post, saveLinkedTokens, shopUrl, storeFor } from './shopify.client.js';
import { ShopifyStoreState } from './shopify.models.js';

export const INSTALL_SCOPES = 'read_orders,read_all_orders,read_customers';
const STATE_TTL_MS = 10 * 60 * 1000;
const MAX_CLOCK_SKEW_S = 24 * 60 * 60;

export const installUrl = () => `${config.shopify.webhookUrl}/install`;
export const callbackUrl = () => `${config.shopify.webhookUrl}/callback`;

const hashState = (state) => createHash('sha256').update(String(state)).digest('hex');

/** Shopify's signature on an install or callback URL. */
export function isValidQuerySignature(query, secret) {
  const { hmac } = query ?? {};
  if (!hmac || !secret || typeof hmac !== 'string') return false;
  const rest = Object.fromEntries(
    Object.entries(query).filter(([key]) => key !== 'hmac' && key !== 'signature'),
  );
  const message = Object.keys(rest)
    .sort()
    .map((key) => `${key}=${Array.isArray(rest[key]) ? rest[key].join(',') : rest[key]}`)
    .join('&');
  const expected = createHmac('sha256', secret).update(message).digest();
  const given = Buffer.from(hmac, 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

function signedStore(query) {
  const store = storeFor(query.shop);
  if (!store) throw ApiError.notFound('This store is not set up in the CRM.', { code: 'UNKNOWN_STORE' });
  if (!isValidQuerySignature(query, store.clientSecret))
    throw ApiError.unauthorized('The link is not signed by Shopify.', { code: 'INVALID_SIGNATURE' });
  const age = Math.abs(Date.now() / 1000 - Number(query.timestamp));
  if (!Number.isFinite(age) || age > MAX_CLOCK_SKEW_S)
    throw ApiError.badRequest('The link is too old. Start again from Shopify.', { code: 'LINK_EXPIRED' });
  return store;
}

/** Step 2: where to send the browser to approve the app (Shopify's approval page). */
export async function startInstall(query) {
  const store = signedStore(query);
  const state = randomBytes(24).toString('hex');
  await ShopifyStoreState.updateOne(
    { store: store.domain },
    { $set: { installState: hashState(state), installStateExpiresAt: new Date(Date.now() + STATE_TTL_MS) } },
    { upsert: true },
  );
  const params = new URLSearchParams({
    client_id: store.clientId,
    scope: INSTALL_SCOPES,
    redirect_uri: callbackUrl(),
    state,
  });
  return `https://${store.domain}/admin/oauth/authorize?${params}`;
}

/** Step 3: swap the code for tokens and save them. Returns the store. */
export async function finishInstall(query) {
  const store = signedStore(query);
  if (!query.code || !query.state)
    throw ApiError.badRequest('Shopify did not send an approval code.', { code: 'NO_CODE' });
  const claimed = await ShopifyStoreState.findOneAndUpdate(
    { store: store.domain, installState: hashState(query.state), installStateExpiresAt: { $gt: new Date() } },
    { $set: { installState: null, installStateExpiresAt: null } },
  );
  if (!claimed)
    throw ApiError.badRequest('This approval has expired or was already used. Start again from Shopify.', {
      code: 'STATE_MISMATCH',
    });

  const res = await post(shopUrl(store, '/admin/oauth/access_token'), {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({
      client_id: store.clientId,
      client_secret: store.clientSecret,
      code: String(query.code),
      expiring: '1',
    }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.access_token) {
    const reason = String(body.error_description ?? body.error ?? `HTTP ${res.status}`).slice(0, 200);
    throw ApiError.badRequest(`Shopify refused the approval code: ${reason}`, {
      code: 'TOKEN_EXCHANGE_FAILED',
    });
  }
  await saveLinkedTokens(store, body, { installed: true });
  logger.info(`Shopify: ${store.domain} connected by install link`);
  return store;
}
