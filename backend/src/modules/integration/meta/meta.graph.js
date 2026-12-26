/**
 * Minimal Meta Graph API client (plain fetch, no SDK).
 *
 * Every call carries `appsecret_proof`, so the calls keep working if "Require App Secret" is
 * switched on in the Meta app (recommended: a leaked token alone is then useless).
 *
 * Rate limits: Meta reports how much of each limit is used in the X-App-Usage,
 * X-Page-Usage and X-Business-Use-Case-Usage headers. The highest share seen recently is kept
 * (`graphUsage()`), so bulk imports can slow down before Meta starts refusing. A refused call
 * (codes 4, 17, 32, 613, 80001–80014) throws a MetaGraphError with `isRateLimit` and
 * `retryAfterMs`, and further calls wait until then instead of making it worse.
 */
import { createHmac } from 'node:crypto';
import { config } from '#config/env.js';

const GRAPH_ORIGIN = 'https://graph.facebook.com';
const TIMEOUT_MS = 15_000;
const MINUTE = 60 * 1000;
// Meta's throttling error codes (app, user, page, custom, and business use case limits).
const RATE_LIMIT_CODES = new Set([4, 17, 32, 613]);
const isRateLimitCode = (code) => RATE_LIMIT_CODES.has(code) || (code >= 80001 && code <= 80014);
// How long to back off when Meta doesn't say.
const DEFAULT_RATE_LIMIT_WAIT_MS = 5 * MINUTE;

export class MetaGraphError extends Error {
  constructor(
    message,
    {
      status = null,
      code = null,
      subcode = null,
      retryAfterMs = null,
      cause,
      type = null,
      userTitle = null,
      userMessage = null,
      errorData = null,
      isTransient = null,
      fbtraceId = null,
      requestId = null,
    } = {},
  ) {
    super(message, { cause });
    this.name = 'MetaGraphError';
    this.status = status;
    this.code = code;
    this.subcode = subcode;
    // Rate limited: how long Meta asks us to wait.
    this.retryAfterMs = retryAfterMs;
    // Meta's own diagnostics, kept for support tickets (see diagnostics()).
    this.type = type;
    this.userTitle = userTitle;
    this.userMessage = userMessage;
    this.errorData = errorData;
    this.isTransient = isTransient;
    this.fbtraceId = fbtraceId;
    this.requestId = requestId;
  }

  /** Meta is throttling us: wait `retryAfterMs`, then try again. */
  get isRateLimit() {
    return isRateLimitCode(this.code);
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

  /**
   * What can be logged or shown to a Developer: Meta's codes and trace ids, and its own texts with
   * long digit runs masked (a recipient's number can appear in them). Never the token, the proof,
   * the request URL or the request body.
   */
  diagnostics() {
    return {
      http: this.status,
      code: this.code,
      subcode: this.subcode,
      type: maskDigits(this.type),
      message: maskDigits(this.message),
      title: maskDigits(this.userTitle),
      userMessage: maskDigits(this.userMessage),
      details: maskDigits(typeof this.errorData?.details === 'string' ? this.errorData.details : null),
      isTransient: typeof this.isTransient === 'boolean' ? this.isTransient : null,
      fbtraceId: safeId(this.fbtraceId),
      requestId: safeId(this.requestId),
    };
  }
}

/** Meta's free text, cut short and with any run of 7+ digits (a phone number) masked. */
function maskDigits(value) {
  if (typeof value !== 'string' || !value) return null;
  return value.replace(/\+?\d[\d\s-]{5,}\d/g, '[number]').slice(0, 300);
}

/** Trace ids are short letters, digits, "_" and "-"; anything else is dropped. */
const safeId = (value) => (typeof value === 'string' && /^[\w+/=-]{1,64}$/.test(value) ? value : null);

/** `appSecret`: the secret of the app the token belongs to (default: the main Meta app's). */
function authParams(token, proof, appSecret = config.meta.appSecret) {
  const params = { access_token: token };
  if (proof) params.appsecret_proof = createHmac('sha256', appSecret).update(token).digest('hex');
  return params;
}

// ---- Usage and throttling ----

const usage = { percent: 0, at: 0 };
let pausedUntil = 0;

/** Highest usage share (0–100) Meta reported in the last few minutes. */
export function graphUsage() {
  return Date.now() - usage.at > 5 * MINUTE ? 0 : usage.percent;
}

/** Until when calls are held back after Meta throttled us (ms timestamp, 0 if not). */
export function graphPausedUntil() {
  return pausedUntil > Date.now() ? pausedUntil : 0;
}

/** For tests. */
export function resetGraphThrottle() {
  usage.percent = 0;
  usage.at = 0;
  pausedUntil = 0;
}

function parseHeader(value) {
  if (!value) return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

/**
 * Reads the usage headers. Returns the minutes Meta says it will take to regain access (BUC),
 * if any.
 */
function readUsage(headers) {
  const percents = [];
  let regainMinutes = 0;
  for (const name of ['x-app-usage', 'x-page-usage', 'x-ad-account-usage']) {
    const value = parseHeader(headers.get(name));
    if (value) percents.push(value.call_count ?? 0, value.total_cputime ?? 0, value.total_time ?? 0);
  }
  const buc = parseHeader(headers.get('x-business-use-case-usage'));
  for (const entries of Object.values(buc ?? {})) {
    for (const entry of Array.isArray(entries) ? entries : []) {
      percents.push(entry.call_count ?? 0, entry.total_cputime ?? 0, entry.total_time ?? 0);
      regainMinutes = Math.max(regainMinutes, Number(entry.estimated_time_to_regain_access) || 0);
    }
  }
  if (percents.length > 0) {
    usage.percent = Math.max(...percents.map(Number).filter(Number.isFinite));
    usage.at = Date.now();
  }
  return regainMinutes;
}

async function send(url, init) {
  if (pausedUntil > Date.now()) {
    throw new MetaGraphError('Meta asked us to slow down; waiting before calling again', {
      status: 429,
      code: 4,
      retryAfterMs: pausedUntil - Date.now(),
    });
  }

  let response;
  try {
    response = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (error) {
    const reason = error.name === 'TimeoutError' ? 'timed out' : error.message;
    throw new MetaGraphError(`Could not reach Meta (${reason})`, { cause: error });
  }

  const regainMinutes = response.headers ? readUsage(response.headers) : 0;
  const body = await response.json().catch(() => null);
  if (!response.ok || body?.error) {
    const details = body?.error ?? {};
    const code = details.code ?? null;
    let retryAfterMs = null;
    if (isRateLimitCode(code)) {
      retryAfterMs = regainMinutes > 0 ? regainMinutes * MINUTE : DEFAULT_RATE_LIMIT_WAIT_MS;
      pausedUntil = Math.max(pausedUntil, Date.now() + retryAfterMs);
    }
    throw new MetaGraphError(details.message ?? `Meta answered HTTP ${response.status}`, {
      status: response.status,
      code,
      subcode: details.error_subcode ?? null,
      retryAfterMs,
      type: typeof details.type === 'string' ? details.type : null,
      userTitle: typeof details.error_user_title === 'string' ? details.error_user_title : null,
      userMessage: typeof details.error_user_msg === 'string' ? details.error_user_msg : null,
      errorData: details.error_data && typeof details.error_data === 'object' ? details.error_data : null,
      isTransient: typeof details.is_transient === 'boolean' ? details.is_transient : null,
      fbtraceId: typeof details.fbtrace_id === 'string' ? details.fbtrace_id : null,
      requestId: response.headers?.get?.('x-fb-request-id') ?? null,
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
 * @param {string} [options.appSecret]  the token's app secret, for the proof (default META_APP_SECRET)
 */
export function graphGet(
  path,
  { token = config.meta.accessToken, params = {}, proof = true, appSecret } = {},
) {
  const url = urlFor(path);
  url.search = new URLSearchParams({ ...params, ...authParams(token, proof, appSecret) }).toString();
  return send(url, { method: 'GET' });
}

export function graphPost(
  path,
  { token = config.meta.accessToken, params = {}, proof = true, appSecret } = {},
) {
  return send(urlFor(path), {
    method: 'POST',
    body: new URLSearchParams({ ...params, ...authParams(token, proof, appSecret) }),
  });
}

/** POST with a JSON body (WhatsApp messages: nested objects don't fit form encoding). */
export function graphPostJson(path, body, { token = config.meta.accessToken, proof = true, appSecret } = {}) {
  const url = urlFor(path);
  url.search = new URLSearchParams(authParams(token, proof, appSecret)).toString();
  return send(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

/** POST a multipart form (file uploads, e.g. WhatsApp media). `form` is a FormData. */
export function graphPostForm(path, form, { token = config.meta.accessToken, proof = true, appSecret } = {}) {
  const url = urlFor(path);
  url.search = new URLSearchParams(authParams(token, proof, appSecret)).toString();
  return send(url, { method: 'POST', body: form });
}

/** DELETE (e.g. a WhatsApp message template), with query parameters. */
export function graphDelete(
  path,
  { token = config.meta.accessToken, params = {}, proof = true, appSecret } = {},
) {
  const url = urlFor(path);
  url.search = new URLSearchParams({ ...params, ...authParams(token, proof, appSecret) }).toString();
  return send(url, { method: 'DELETE' });
}

/**
 * POST raw bytes (Meta's resumable upload: the file of an upload session, from offset 0). Meta
 * wants the token as "Authorization: OAuth …" there.
 */
export function graphPostBytes(
  path,
  buffer,
  { token = config.meta.accessToken, proof = true, appSecret } = {},
) {
  const url = urlFor(path);
  url.search = new URLSearchParams(authParams(token, proof, appSecret)).toString();
  return send(url, {
    method: 'POST',
    headers: { Authorization: `OAuth ${token}`, file_offset: '0' },
    body: buffer,
  });
}

/** Every item of a paged list, following Meta's `paging.next` links. */
export async function* graphList(path, options = {}) {
  const { token = config.meta.accessToken, proof = true, appSecret } = options;
  let page = await graphGet(path, options);
  while (true) {
    yield* page.data ?? [];
    if (!page.paging?.next) return;
    const next = new URL(page.paging.next);
    // Only ever send the token back to Meta.
    if (next.origin !== GRAPH_ORIGIN) return;
    for (const [key, value] of Object.entries(authParams(token, proof, appSecret)))
      next.searchParams.set(key, value);
    page = await send(next, { method: 'GET' });
  }
}

/**
 * Facebook Login: swaps a sign-in code (or a short-lived token) for a user token.
 * Uses the app secret, so it never runs in the browser.
 *
 * @param {object} params  { code, redirect_uri } or { grant_type: 'fb_exchange_token', fb_exchange_token }
 * @returns {Promise<{ access_token: string, expires_in?: number }>}
 */
export function exchangeForUserToken(params) {
  const url = urlFor('oauth/access_token');
  url.search = new URLSearchParams({
    client_id: config.meta.login.appId,
    client_secret: config.meta.appSecret,
    ...params,
  }).toString();
  return send(url, { method: 'GET' });
}

/** The Facebook Login dialog link an admin opens to connect pages. */
export function loginDialogUrl(state) {
  const { appId, configId, scopes, redirectUrl } = config.meta.login;
  const url = new URL(`https://www.facebook.com/${config.meta.graphVersion}/dialog/oauth`);
  const params = { client_id: appId, redirect_uri: redirectUrl, state, response_type: 'code' };
  if (configId) params.config_id = configId;
  else params.scope = scopes.join(',');
  url.search = new URLSearchParams(params).toString();
  return url.toString();
}
