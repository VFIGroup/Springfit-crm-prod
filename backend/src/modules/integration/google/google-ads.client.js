/**
 * Minimal Google Ads API client (REST, plain fetch, no SDK): runs Google Ads Query Language
 * (GAQL) searches. Access comes from the Google Cloud project of the OAuth client; a developer
 * token is no longer needed and is only sent if GOOGLE_ADS_DEVELOPER_TOKEN is set.
 */
import { config } from '#config/env.js';
import { fetchJson, getAccessToken, GoogleAdsError } from './google-ads.auth.js';

const ORIGIN = 'https://googleads.googleapis.com';
const MAX_PAGES = 50;

/** "1234567890" -> "123-456-7890", as Google Ads shows account ids. */
export const formatCustomerId = (id) => String(id).replace(/^(\d{3})(\d{3})(\d{4})$/, '$1-$2-$3');

/** The first error of a Google Ads API error body: { code: 'USER_PERMISSION_DENIED', message }. */
function readError(body, status) {
  const failure = (body?.error?.details ?? []).find((detail) => Array.isArray(detail?.errors));
  const first = failure?.errors?.[0];
  const code = first?.errorCode ? Object.values(first.errorCode)[0] : body?.error?.status;
  return {
    code: typeof code === 'string' ? code : `HTTP_${status}`,
    message: first?.message ?? body?.error?.message ?? `Google Ads answered HTTP ${status}`,
  };
}

async function call(path, { method = 'GET', body } = {}) {
  const token = await getAccessToken();
  const headers = { authorization: `Bearer ${token}` };
  if (body) headers['content-type'] = 'application/json';
  const { developerToken, loginCustomerId, apiVersion } = config.google.ads;
  if (developerToken) headers['developer-token'] = developerToken;
  if (loginCustomerId) headers['login-customer-id'] = loginCustomerId;

  const { response, body: result } = await fetchJson(`${ORIGIN}/${apiVersion}/${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok) {
    const { code, message } = readError(result, response.status);
    throw new GoogleAdsError(code, message, { status: response.status });
  }
  return result ?? {};
}

/**
 * Every row of a GAQL query on one account, page by page.
 *
 * @param {string} customerId  10 digits, no dashes
 * @param {string} query
 */
export async function* search(customerId, query) {
  let pageToken;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const result = await call(`customers/${customerId}/googleAds:search`, {
      method: 'POST',
      body: pageToken ? { query, pageToken } : { query },
    });
    yield* result.results ?? [];
    pageToken = result.nextPageToken;
    if (!pageToken) return;
  }
}

/** The accounts the signed-in person can open directly: ['4589723823', …]. */
export async function listAccessibleCustomers() {
  const result = await call('customers:listAccessibleCustomers');
  return (result.resourceNames ?? []).map((name) => name.split('/').pop());
}

/** One account's name, time zone and whether it is a manager account. */
export async function getCustomer(customerId) {
  for await (const row of search(
    customerId,
    'SELECT customer.id, customer.descriptive_name, customer.time_zone, customer.manager FROM customer',
  )) {
    return {
      id: String(row.customer?.id ?? customerId),
      name: row.customer?.descriptiveName ?? '',
      timeZone: row.customer?.timeZone ?? '',
      manager: row.customer?.manager === true,
    };
  }
  return null;
}
