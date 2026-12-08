/**
 * Tokens and health of pages connected through Facebook Login (see meta-page-connection.model.js).
 *
 * The lead worker asks `connectionFor(pageId)` for every Meta lead. Pages in META_PAGE_BRANDS
 * never have a connection, so they keep using the System User exactly as before.
 *
 * When Meta refuses a connected page's token, `reportPageProblem()` records why, so the admin
 * banner can say what to do:
 *   - token rejected (code 190 / 102)          → needs_reconnect: someone signs in again
 *   - token fine but no access to the leads    → leads_access_blocked: the page owner's Leads
 *     (codes 10, 200–299, or 100 subcode 33)     Access settings don't allow us
 * The leads themselves stay queued with their leadgen_id and are retried after it's fixed.
 */
import { logger } from '#config/logger.js';
import { decryptField } from '#utils/field-encryption.js';
import { MetaGraphError } from './meta.graph.js';
import { META_PAGE_STATUSES as STATUS, MetaPageConnection } from './meta-page-connection.model.js';

// Connections change rarely; re-read them at most this often (per page) in each API process.
const CACHE_MS = 60 * 1000;
const cache = new Map(); // pageId -> { value, expiresAt }

export function clearConnectionCache(pageId) {
  if (pageId) cache.delete(pageId);
  else cache.clear();
}

/**
 * The Facebook Login connection for a page, or null if the page has none.
 * @returns {Promise<{ pageId, pageName, brand, status, token } | null>}
 */
export async function connectionFor(pageId) {
  const cached = cache.get(pageId);
  if (cached && cached.expiresAt > Date.now()) return cached.value;

  const doc = await MetaPageConnection.findOne({ pageId }).select('+tokenEnc').lean();
  const value = doc
    ? {
        pageId: doc.pageId,
        pageName: doc.pageName,
        brand: doc.brand,
        status: doc.status,
        token: decryptField(doc.tokenEnc),
      }
    : null;
  cache.set(pageId, { value, expiresAt: Date.now() + CACHE_MS });
  return value;
}

/** Which kind of problem a Graph API error is, for a connected page (null: not a page problem). */
export function classifyPageError(error) {
  if (!(error instanceof MetaGraphError)) return null;
  if (error.isTokenError || error.code === 102) return STATUS.NEEDS_RECONNECT;
  if (error.isPermissionError || (error.code === 100 && error.subcode === 33)) {
    return STATUS.LEADS_ACCESS_BLOCKED;
  }
  return null;
}

/**
 * Records that Meta refused this page's token. Returns the new status (or null if the error
 * isn't about the page's access, e.g. Meta was down).
 */
export async function reportPageProblem(pageId, error) {
  const status = classifyPageError(error);
  if (!status) return null;

  const code = status === STATUS.NEEDS_RECONNECT ? 'META_TOKEN_INVALID' : 'META_LEADS_ACCESS_BLOCKED';
  await MetaPageConnection.updateOne(
    { pageId },
    {
      $set: {
        status,
        problem: {
          code,
          graphCode: error.code ?? null,
          graphSubcode: error.subcode ?? null,
          message: String(error.message).slice(0, 500),
          at: new Date(),
        },
      },
    },
  );
  clearConnectionCache(pageId);
  logger.warn(
    { pageId, status, graphCode: error.code, graphSubcode: error.subcode },
    `Meta page ${pageId}: ${status === STATUS.NEEDS_RECONNECT ? 'sign-in no longer valid' : 'leads access blocked'}`,
  );
  return status;
}

/**
 * A lead was read with this page's token: the access works. Clears a "leads access blocked"
 * flag (the page owner fixed it), but never a "needs reconnect" one (that needs a new sign-in).
 */
export async function markPageLeadRead(pageId) {
  const now = new Date();
  await MetaPageConnection.updateOne({ pageId }, { $set: { lastLeadAt: now } });
  const result = await MetaPageConnection.updateOne(
    { pageId, status: STATUS.LEADS_ACCESS_BLOCKED },
    { $set: { status: STATUS.ACTIVE, problem: null } },
  );
  if (result.modifiedCount > 0) clearConnectionCache(pageId);
}
