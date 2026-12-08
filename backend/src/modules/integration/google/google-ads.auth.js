/**
 * Signing the CRM in to Google Ads (OAuth 2.0, "Desktop app" client, PKCE).
 *
 * `npm run google -- connect` calls startSignIn(): it prints a Google sign-in link. Someone with
 * access to the Google Ads accounts signs in and clicks Allow; Google sends the browser to
 * http://127.0.0.1:<port>/?code=…, and finishSignIn() swaps that code for a refresh token, stored
 * encrypted. From then on getAccessToken() gets short-lived access tokens with it, by itself.
 *
 * The only scope asked for is Google Ads (Google has no read-only one). The CRM only reads.
 */
import { createHash, randomBytes } from 'node:crypto';
import { config } from '#config/env.js';
import { decryptField, encryptField } from '#utils/field-encryption.js';
import { CONNECTION_KEY, GoogleAdsConnection } from './google-ads.connection.model.js';

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
export const ADS_SCOPE = 'https://www.googleapis.com/auth/adwords';

const TIMEOUT_MS = 20_000;
const SIGN_IN_VALID_MS = 15 * 60 * 1000;
// Renew an access token this long before Google says it expires.
const EXPIRY_MARGIN_MS = 2 * 60 * 1000;

export class GoogleAdsError extends Error {
  /**
   * @param {string} code     ours (NOT_CONNECTED, SIGN_IN_EXPIRED, NETWORK…) or Google's error code
   * @param {object} [options]
   * @param {number|null} [options.status]  HTTP status, null if Google couldn't be reached
   */
  constructor(code, message, { status = null, cause } = {}) {
    super(message, { cause });
    this.name = 'GoogleAdsError';
    this.code = code;
    this.status = status;
  }

  /** The sign-in is missing, expired or revoked: someone has to run `connect` again. */
  get needsSignIn() {
    return ['NOT_CONNECTED', 'SIGN_IN_EXPIRED'].includes(this.code);
  }
}

/** fetch() with a timeout, returning the parsed JSON body (or null) and the response. */
export async function fetchJson(url, init) {
  let response;
  try {
    response = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (error) {
    const reason = error.name === 'TimeoutError' ? 'timed out' : error.message;
    throw new GoogleAdsError('NETWORK', `Could not reach Google (${reason})`, { cause: error });
  }
  const body = await response.json().catch(() => null);
  return { response, body };
}

function assertConfigured() {
  if (!config.google.ads.clientId) {
    throw new GoogleAdsError(
      'NOT_CONFIGURED',
      'GOOGLE_ADS_CLIENT_ID and GOOGLE_ADS_CLIENT_SECRET are not set in backend/.env',
    );
  }
}

const base64url = (buffer) => buffer.toString('base64url');

/**
 * Starts a sign-in. Returns the link to open; Google sends the browser back to `redirectUri`.
 * A Desktop app client accepts any http://127.0.0.1:<port> address without registering it.
 */
export async function startSignIn({ redirectUri }) {
  assertConfigured();
  const state = base64url(randomBytes(24));
  const verifier = base64url(randomBytes(48));
  const challenge = base64url(createHash('sha256').update(verifier).digest());

  await GoogleAdsConnection.updateOne(
    { key: CONNECTION_KEY },
    {
      $set: {
        pending: {
          state,
          verifierEnc: encryptField(verifier),
          redirectUri,
          expiresAt: new Date(Date.now() + SIGN_IN_VALID_MS),
        },
      },
    },
    { upsert: true },
  );

  const url = new URL(AUTH_URL);
  url.search = new URLSearchParams({
    client_id: config.google.ads.clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: ADS_SCOPE,
    // A refresh token, so the CRM can keep reading without anyone signing in again.
    access_type: 'offline',
    prompt: 'consent',
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  }).toString();
  return url.toString();
}

/**
 * The code and state from what Google sent the browser back to: the full address
 * ("http://127.0.0.1:8765/?state=…&code=…"), or its query string.
 */
export function readRedirect(text) {
  const value = String(text ?? '').trim();
  const query = value.includes('?') ? value.slice(value.indexOf('?') + 1) : value;
  const params = new URLSearchParams(query);
  return { code: params.get('code'), state: params.get('state'), error: params.get('error') };
}

/** Finishes the sign-in started by startSignIn(): stores the refresh token (encrypted). */
export async function finishSignIn({ code, state, error }) {
  assertConfigured();
  if (error) {
    throw new GoogleAdsError(
      'SIGN_IN_REFUSED',
      error === 'access_denied' ? 'Access was not allowed on the Google screen.' : `Google said: ${error}`,
    );
  }
  const connection = await GoogleAdsConnection.findOne({ key: CONNECTION_KEY }).lean();
  const pending = connection?.pending;
  if (!pending || pending.expiresAt < new Date()) {
    throw new GoogleAdsError('SIGN_IN_EXPIRED', 'No sign-in in progress (or it expired): run connect again.');
  }
  if (!code || state !== pending.state) {
    throw new GoogleAdsError(
      'SIGN_IN_MISMATCH',
      'That address is not from the sign-in link this CRM printed last. Use the latest link.',
    );
  }

  const { response, body } = await fetchJson(TOKEN_URL, {
    method: 'POST',
    body: new URLSearchParams({
      client_id: config.google.ads.clientId,
      client_secret: config.google.ads.clientSecret,
      code,
      code_verifier: decryptField(pending.verifierEnc),
      redirect_uri: pending.redirectUri,
      grant_type: 'authorization_code',
    }),
  });
  if (!response.ok) {
    throw new GoogleAdsError(
      'SIGN_IN_FAILED',
      `Google refused the sign-in: ${body?.error_description ?? body?.error ?? `HTTP ${response.status}`}`,
      { status: response.status },
    );
  }
  if (!body?.refresh_token) {
    throw new GoogleAdsError('SIGN_IN_FAILED', 'Google did not return a refresh token. Run connect again.');
  }
  const granted = String(body.scope ?? '').split(' ');
  if (!granted.includes(ADS_SCOPE)) {
    throw new GoogleAdsError(
      'SIGN_IN_FAILED',
      'Google Ads access was not granted (the box was unticked on the Google screen). Run connect again.',
    );
  }

  await GoogleAdsConnection.updateOne(
    { key: CONNECTION_KEY },
    {
      $set: {
        refreshTokenEnc: encryptField(body.refresh_token),
        connectedAt: new Date(),
        pending: null,
        lastPollError: null,
      },
    },
  );
  cachedToken = null;
}

let cachedToken = null;

/** A valid access token, renewed with the stored refresh token when needed. */
export async function getAccessToken() {
  if (cachedToken && cachedToken.expiresAt > Date.now() + EXPIRY_MARGIN_MS) return cachedToken.value;
  assertConfigured();

  const connection = await GoogleAdsConnection.findOne({ key: CONNECTION_KEY }).lean();
  if (!connection?.refreshTokenEnc) {
    throw new GoogleAdsError(
      'NOT_CONNECTED',
      'Google Ads is not connected yet: run npm run google -- connect',
    );
  }
  const { response, body } = await fetchJson(TOKEN_URL, {
    method: 'POST',
    body: new URLSearchParams({
      client_id: config.google.ads.clientId,
      client_secret: config.google.ads.clientSecret,
      refresh_token: decryptField(connection.refreshTokenEnc),
      grant_type: 'refresh_token',
    }),
  });
  if (!response.ok) {
    // invalid_grant: revoked, the person lost access, or the password changed.
    const expired = body?.error === 'invalid_grant';
    throw new GoogleAdsError(
      expired ? 'SIGN_IN_EXPIRED' : 'TOKEN_REFUSED',
      expired
        ? 'The Google sign-in is no longer valid (revoked or expired): run npm run google -- connect again'
        : `Google refused to renew access: ${body?.error_description ?? body?.error ?? `HTTP ${response.status}`}`,
      { status: response.status },
    );
  }
  cachedToken = { value: body.access_token, expiresAt: Date.now() + Number(body.expires_in ?? 3600) * 1000 };
  return cachedToken.value;
}

/** Signs the CRM out of Google Ads: revokes the refresh token at Google and deletes it. */
export async function disconnect() {
  const connection = await GoogleAdsConnection.findOne({ key: CONNECTION_KEY }).lean();
  let revoked = false;
  if (connection?.refreshTokenEnc) {
    const { response } = await fetchJson(REVOKE_URL, {
      method: 'POST',
      body: new URLSearchParams({ token: decryptField(connection.refreshTokenEnc) }),
    }).catch(() => ({ response: null }));
    revoked = Boolean(response?.ok);
  }
  await GoogleAdsConnection.updateOne(
    { key: CONNECTION_KEY },
    { $set: { refreshTokenEnc: null, connectedAt: null, pending: null } },
  );
  cachedToken = null;
  return { wasConnected: Boolean(connection?.refreshTokenEnc), revoked };
}

/** Forgets the cached access token (tests, or after connecting from another process). */
export function clearAccessToken() {
  cachedToken = null;
}
