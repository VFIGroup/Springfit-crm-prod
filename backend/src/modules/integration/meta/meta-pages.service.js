/**
 * Developer → Integrations: Facebook pages connected through Facebook Login.
 *
 * For pages the System User can't be given (owned by a business portfolio we can't access), a
 * person who manages the page signs in with Facebook through our "VFI CRM" app:
 *
 *   startLogin()    the admin gets the Facebook Login link (state stored as a hash, 10 minutes)
 *   finishLogin()   Facebook sent them back: code → short-lived user token → long-lived user token
 *                   → /me/accounts. Page tokens made from a long-lived user token don't expire.
 *                   They are kept encrypted on the login session; only names go to the browser.
 *   connectPages()  the admin picks pages and brands: their tokens move to MetaPageConnection,
 *                   the app is subscribed to each page's `leadgen` webhook, the access is checked,
 *                   and any leads that were waiting for the page are fetched again.
 *
 * From then on the existing webhook and worker handle the page's leads (see pageTokenFor()).
 */
import { config } from '#config/env.js';
import { logger } from '#config/logger.js';
import { LEAD_BRAND_KEYS, LEAD_SOURCES } from '#constants/leads.js';
import { AUDIT_ACTIONS } from '#modules/audit/audit-log.model.js';
import { recordAudit } from '#modules/audit/audit.service.js';
import { ApiError } from '#utils/api-error.js';
import { generateSecureToken, hashToken } from '#utils/crypto.js';
import { encryptField } from '#utils/field-encryption.js';
import { INBOUND_LEAD_STATUSES, InboundLead } from '../inbound-lead.model.js';
import { processInboundLeadsSoon } from '../inbound-lead.worker.js';
import {
  exchangeForUserToken,
  graphGet,
  graphList,
  graphPost,
  loginDialogUrl,
  MetaGraphError,
} from './meta.graph.js';
import { importMetaHistory } from './meta.history.js';
import {
  META_IMPORT_STATUSES as IMPORT,
  META_PAGE_STATUSES as STATUS,
  MetaPageConnection,
} from './meta-page-connection.model.js';
import {
  classifyPageError,
  clearConnectionCache,
  connectionFor,
  reportPageProblem,
} from './meta-page-tokens.js';
import { MetaLoginSession } from './meta-login-session.model.js';

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
const LOGIN_VALID_MS = 10 * MINUTE;
// Meta keeps leads for 90 days.
const META_RETENTION_DAYS = 90;
const IMPORT_LEASE_MS = 10 * MINUTE;
// Lead problems that a reconnect (or the owner fixing Leads Access) can clear.
const HELD_ERROR_CODES = [
  'META_PAGE_NEEDS_RECONNECT',
  'META_LEADS_ACCESS_BLOCKED',
  'META_TOKEN_INVALID',
  'META_NO_ACCESS',
  'META_API_ERROR',
  'META_RATE_LIMITED',
  'BRAND_NOT_MAPPED',
  'NO_ACCESS_TOKEN',
];

function ensureLoginEnabled() {
  if (!config.meta.login.enabled) {
    throw ApiError.badRequest(
      'Facebook Login is not set up on this server: set META_APP_ID and META_APP_SECRET.',
      { code: 'META_LOGIN_NOT_CONFIGURED' },
    );
  }
}

const usesSystemUser = (pageId) => config.meta.pageBrands.has(pageId);

// ---- Reading ----

/** A connection as the admin screen shows it. Never includes the token. */
function serialize(doc, heldLeads = 0) {
  return {
    pageId: doc.pageId,
    pageName: doc.pageName ?? null,
    brand: doc.brand,
    status: doc.status,
    problem: doc.problem ?? null,
    facebookUser: doc.facebookUser?.name ? { name: doc.facebookUser.name } : null,
    tasks: doc.tasks ?? [],
    connectedAt: doc.connectedAt,
    connectedBy: doc.connectedBy?.name
      ? { id: String(doc.connectedBy._id), name: doc.connectedBy.name }
      : null,
    lastLeadAt: doc.lastLeadAt ?? null,
    lastCheck: doc.lastCheck ?? null,
    lastImport: doc.lastImport
      ? {
          status: doc.lastImport.status,
          since: doc.lastImport.since,
          until: doc.lastImport.until,
          startedAt: doc.lastImport.startedAt,
          finishedAt: doc.lastImport.finishedAt,
          counts: doc.lastImport.counts ?? {},
          error: doc.lastImport.error ?? null,
        }
      : null,
    heldLeads,
  };
}

/** Leads queued for each page that are waiting (or gave up) because of a page problem. */
async function heldLeadCounts(pageIds) {
  if (pageIds.length === 0) return new Map();
  const rows = await InboundLead.aggregate([
    {
      $match: {
        source: LEAD_SOURCES.META,
        'payload.pageId': { $in: pageIds },
        status: { $in: [INBOUND_LEAD_STATUSES.PENDING, INBOUND_LEAD_STATUSES.FAILED] },
        'error.code': { $in: HELD_ERROR_CODES },
      },
    },
    { $group: { _id: '$payload.pageId', count: { $sum: 1 } } },
  ]);
  return new Map(rows.map((row) => [row._id, row.count]));
}

/** Everything the Integrations screen shows for Meta. */
export async function getMetaIntegration() {
  const docs = await MetaPageConnection.find()
    .sort({ connectedAt: 1 })
    .populate('connectedBy', 'name')
    .lean();
  const held = await heldLeadCounts(docs.map((doc) => doc.pageId));
  return {
    login: {
      enabled: config.meta.login.enabled,
      mode: config.meta.login.configId ? 'business' : 'classic',
      redirectUrl: config.meta.login.redirectUrl,
    },
    webhookEnabled: config.meta.webhookEnabled,
    systemUserPages: [...config.meta.pageBrands].map(([pageId, brand]) => ({ pageId, brand })),
    pages: docs.map((doc) => serialize(doc, held.get(doc.pageId) ?? 0)),
  };
}

async function getConnection(pageId) {
  const doc = await MetaPageConnection.findOne({ pageId }).populate('connectedBy', 'name').lean();
  if (!doc) throw ApiError.notFound('That page is not connected', { code: 'META_PAGE_NOT_FOUND' });
  return doc;
}

async function serializeOne(pageId) {
  const doc = await getConnection(pageId);
  const held = await heldLeadCounts([pageId]);
  return serialize(doc, held.get(pageId) ?? 0);
}

// ---- Facebook Login ----

/** Step 1: the Facebook Login link for this admin. */
export async function startLogin(actor) {
  ensureLoginEnabled();
  const state = generateSecureToken();
  await MetaLoginSession.create({
    stateHash: hashToken(state),
    user: actor.id,
    expiresAt: new Date(Date.now() + LOGIN_VALID_MS),
  });
  return { url: loginDialogUrl(state) };
}

function sessionView(session) {
  return {
    id: String(session._id),
    facebookUser: session.facebookUser?.name ? { name: session.facebookUser.name } : null,
    expiresAt: session.expiresAt,
    pages: session.pages.map((page) => ({
      pageId: page.pageId,
      name: page.name ?? null,
      tasks: page.tasks ?? [],
      hasToken: Boolean(page.tokenEnc),
      usesSystemUser: usesSystemUser(page.pageId),
    })),
  };
}

const loginFailed = (message) => ApiError.badRequest(message, { code: 'META_LOGIN_FAILED' });

/** Step 2: Facebook sent the admin back with `code` and `state`. */
export async function finishLogin(actor, { code, state }) {
  ensureLoginEnabled();
  // Used once: taken atomically, so the same code can't be swapped twice.
  const session = await MetaLoginSession.findOneAndUpdate(
    { stateHash: hashToken(state), user: actor.id, completedAt: null, expiresAt: { $gt: new Date() } },
    { $set: { completedAt: new Date() } },
    { returnDocument: 'after' },
  );
  if (!session) {
    throw loginFailed(
      'This Facebook sign-in has expired or was already used. Click "Connect a page" to try again.',
    );
  }

  let pages;
  let facebookUser;
  try {
    const short = await exchangeForUserToken({ code, redirect_uri: config.meta.login.redirectUrl });
    const long = await exchangeForUserToken({
      grant_type: 'fb_exchange_token',
      fb_exchange_token: short.access_token,
    });
    const userToken = long.access_token;
    facebookUser = await graphGet('me', { token: userToken, params: { fields: 'id,name' } });
    pages = [];
    for await (const page of graphList('me/accounts', {
      token: userToken,
      params: { fields: 'id,name,tasks,access_token', limit: '100' },
    })) {
      pages.push({
        pageId: String(page.id),
        name: page.name,
        tasks: page.tasks ?? [],
        tokenEnc: encryptField(page.access_token),
      });
    }
  } catch (error) {
    if (error instanceof MetaGraphError) {
      logger.warn(
        { graphCode: error.code, graphSubcode: error.subcode },
        'Facebook Login: Meta refused the sign-in',
      );
      throw loginFailed(`Facebook didn't accept the sign-in: ${error.message}`);
    }
    throw error;
  }

  session.facebookUser = { id: String(facebookUser.id), name: facebookUser.name };
  session.pages = pages;
  session.expiresAt = new Date(Date.now() + LOGIN_VALID_MS);
  await session.save();
  return sessionView(session);
}

async function completedSession(actor, sessionId) {
  const session = await MetaLoginSession.findOne({
    _id: sessionId,
    user: actor.id,
    completedAt: { $ne: null },
    expiresAt: { $gt: new Date() },
  });
  if (!session) {
    throw loginFailed('This Facebook sign-in has expired. Click "Connect a page" to sign in again.');
  }
  return session;
}

/** The pages of a finished sign-in (e.g. after a page reload). No tokens. */
export async function getLoginSession(actor, sessionId) {
  return sessionView(await completedSession(actor, sessionId));
}

// ---- Connecting ----

/** Turns on the page's `leadgen` webhook for our app. */
async function subscribePage(pageId, token) {
  await graphPost(`${pageId}/subscribed_apps`, { token, params: { subscribed_fields: 'leadgen' } });
}

/**
 * Leads queued for this page that are waiting (or gave up) because of a page problem: try them
 * again now, with a fresh set of attempts. Nothing is lost while a page needs fixing.
 */
async function requeueHeldLeads(pageId) {
  const result = await InboundLead.updateMany(
    {
      source: LEAD_SOURCES.META,
      'payload.pageId': pageId,
      status: { $in: [INBOUND_LEAD_STATUSES.PENDING, INBOUND_LEAD_STATUSES.FAILED] },
      'error.code': { $in: HELD_ERROR_CODES },
    },
    { $set: { status: INBOUND_LEAD_STATUSES.PENDING, nextAttemptAt: new Date(), attempts: 0 } },
  );
  if (result.modifiedCount > 0) {
    logger.info({ pageId, count: result.modifiedCount }, 'Meta page: waiting leads queued again');
    processInboundLeadsSoon();
  }
  return result.modifiedCount;
}

/**
 * Step 3: connect the pages the admin picked, each with a brand.
 * @param {{ sessionId: string, pages: { pageId: string, brand: string }[] }} input
 */
export async function connectPages(actor, { sessionId, pages }, requestInfo) {
  ensureLoginEnabled();
  const session = await completedSession(actor, sessionId);
  const available = new Map(session.pages.map((page) => [page.pageId, page]));

  for (const { pageId, brand } of pages) {
    const page = available.get(pageId);
    if (!page) {
      throw ApiError.badRequest(`Page ${pageId} wasn't in this Facebook sign-in`, {
        code: 'META_PAGE_NOT_IN_LOGIN',
      });
    }
    if (!page.tokenEnc) {
      throw ApiError.badRequest(
        `Facebook gave no access token for "${page.name}": the account needs a role on the page`,
        {
          code: 'META_PAGE_NO_TOKEN',
        },
      );
    }
    if (usesSystemUser(pageId)) {
      throw ApiError.conflict(
        `"${page.name}" is already connected through the System User (META_PAGE_BRANDS)`,
        {
          code: 'META_PAGE_USES_SYSTEM_USER',
        },
      );
    }
    if (!LEAD_BRAND_KEYS.includes(brand)) throw ApiError.badRequest(`Unknown brand "${brand}"`);
  }

  const now = new Date();
  for (const { pageId, brand } of pages) {
    const page = available.get(pageId);
    const before = await MetaPageConnection.findOne({ pageId }).lean();
    await MetaPageConnection.updateOne(
      { pageId },
      {
        $set: {
          pageName: page.name,
          brand,
          tokenEnc: page.tokenEnc,
          facebookUser: session.facebookUser,
          tasks: page.tasks,
          status: STATUS.ACTIVE,
          problem: null,
          connectedBy: actor.id,
        },
        // Reconnecting keeps the original date: leads before it are History, after it live.
        $setOnInsert: { pageId, connectedAt: now },
      },
      { upsert: true },
    );
    clearConnectionCache(pageId);
    const saved = await MetaPageConnection.findOne({ pageId }).select('_id').lean();
    await recordAudit({
      actor,
      action: AUDIT_ACTIONS.META_PAGE_CONNECT,
      target: { type: 'MetaPageConnection', id: saved._id },
      changes: {
        pageId: { from: null, to: pageId },
        page: { from: null, to: page.name },
        brand: { from: before?.brand ?? null, to: brand },
        facebookAccount: { from: before?.facebookUser?.name ?? null, to: session.facebookUser?.name ?? null },
      },
      requestInfo,
    });
  }
  await MetaLoginSession.deleteOne({ _id: session._id });

  const results = [];
  for (const { pageId } of pages) {
    // Subscribing and checking can fail (e.g. Leads Access blocked); the page stays connected
    // and the screen shows the problem.
    await checkPage(pageId, { subscribe: true });
    await requeueHeldLeads(pageId);
    results.push(await serializeOne(pageId));
  }
  return results;
}

// ---- Checking ----

/**
 * Checks a connected page: is the app subscribed to its leads, can its forms be read, can a
 * lead be read? Updates the page's status (and fetches waiting leads again when it's fine).
 * @param {object} [options]
 * @param {boolean} [options.subscribe]  (re)subscribe the app first
 */
export async function checkPage(pageId, { subscribe = false } = {}) {
  const connection = await connectionFor(pageId);
  if (!connection) throw ApiError.notFound('That page is not connected', { code: 'META_PAGE_NOT_FOUND' });
  const { token } = connection;
  const check = {
    at: new Date(),
    subscribed: false,
    formsReadable: false,
    leadsReadable: null,
    formCount: null,
  };
  let problem = null;

  // Keeps the first problem, labelled with the step that hit it.
  const attempt = async (step, fn) => {
    try {
      await fn();
    } catch (error) {
      if (!(error instanceof MetaGraphError)) throw error;
      problem ??= new MetaGraphError(`${step}: ${error.message}`, {
        status: error.status,
        code: error.code,
        subcode: error.subcode,
      });
    }
  };

  if (subscribe) await attempt('Turning on lead notifications', () => subscribePage(pageId, token));

  await attempt('Checking lead notifications', async () => {
    const { data = [] } = await graphGet(`${pageId}/subscribed_apps`, { token });
    const app = data.find((item) => String(item.id) === String(config.meta.login.appId));
    check.subscribed = Boolean(app?.subscribed_fields?.includes('leadgen'));
  });

  const forms = [];
  await attempt('Reading lead forms', async () => {
    const { data = [] } = await graphGet(`${pageId}/leadgen_forms`, {
      token,
      params: { fields: 'id', limit: '100' },
    });
    forms.push(...data);
    check.formsReadable = true;
    check.formCount = data.length;
  });

  // Reading one real lead is the only way to see Leads Access restrictions.
  for (const form of forms.slice(0, 5)) {
    if (check.leadsReadable !== null) break;
    await attempt('Reading leads', async () => {
      const { data = [] } = await graphGet(`${form.id}/leads`, {
        token,
        params: { fields: 'id', limit: '1' },
      });
      if (data.length > 0) check.leadsReadable = true;
    });
    if (problem && classifyPageError(problem)) {
      check.leadsReadable = false;
      break;
    }
  }

  await MetaPageConnection.updateOne({ pageId }, { $set: { lastCheck: check } });
  const pageProblem = problem && classifyPageError(problem);
  if (pageProblem) {
    await reportPageProblem(pageId, problem);
  } else {
    // Everything Meta answered worked: the page is fine again.
    const result = await MetaPageConnection.updateOne(
      { pageId, status: { $ne: STATUS.ACTIVE } },
      { $set: { status: STATUS.ACTIVE, problem: null } },
    );
    clearConnectionCache(pageId);
    if (result.modifiedCount > 0) await requeueHeldLeads(pageId);
    if (problem) {
      // Meta was down or throttling: say so without blaming the page.
      await MetaPageConnection.updateOne(
        { pageId },
        { $set: { 'lastCheck.error': String(problem.message).slice(0, 300) } },
      );
    }
  }
  return serializeOne(pageId);
}

// ---- Import (backfill) ----

/**
 * Starts importing a connected page's older leads (default: Meta's 90 days, up to when it was
 * connected) as History leads, in the background. Leads already in the CRM are skipped, so it
 * can be run again safely. One import per page at a time.
 */
export async function startImport(actor, pageId, { since } = {}, requestInfo) {
  const doc = await getConnection(pageId);
  if (doc.status === STATUS.NEEDS_RECONNECT) {
    throw ApiError.conflict('Reconnect the page before importing', { code: 'META_PAGE_NEEDS_RECONNECT' });
  }
  const until = new Date(doc.connectedAt);
  const oldest = new Date(Date.now() - META_RETENTION_DAYS * DAY);
  const from = since && since > oldest ? since : oldest;
  if (from >= until) {
    throw ApiError.badRequest('There is nothing to import before the page was connected', {
      code: 'META_IMPORT_EMPTY_RANGE',
    });
  }

  const now = new Date();
  const claimed = await MetaPageConnection.findOneAndUpdate(
    {
      pageId,
      $or: [{ 'lastImport.status': { $ne: IMPORT.RUNNING } }, { 'lastImport.lockedUntil': { $lte: now } }],
    },
    {
      $set: {
        lastImport: {
          status: IMPORT.RUNNING,
          since: from,
          until,
          startedAt: now,
          finishedAt: null,
          lockedUntil: new Date(now.getTime() + IMPORT_LEASE_MS),
          counts: {},
          error: null,
          startedBy: actor.id,
        },
      },
    },
  );
  if (!claimed)
    throw ApiError.conflict('An import is already running for this page', { code: 'META_IMPORT_RUNNING' });

  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.META_PAGE_IMPORT,
    target: { type: 'MetaPageConnection', id: doc._id },
    changes: {
      pageId: { from: null, to: pageId },
      since: { from: null, to: from.toISOString() },
      until: { from: null, to: until.toISOString() },
    },
    requestInfo,
  });

  runImport(pageId, { since: from, until }).catch((error) =>
    logger.error({ err: error, pageId }, 'Meta page import crashed'),
  );
  return serializeOne(pageId);
}

/** Runs an import and records its progress on the connection. Never throws. */
export async function runImport(pageId, { since, until }) {
  const total = { found: 0, added: 0, merged: 0, alreadyIn: 0, ignored: 0, failed: 0, retrying: 0 };
  const save = (fields) => MetaPageConnection.updateOne({ pageId }, { $set: fields });
  try {
    for await (const { counts } of importMetaHistory({ since, until, pageIds: [pageId] })) {
      for (const key of Object.keys(total)) total[key] += counts[key];
      await save({
        'lastImport.counts': total,
        'lastImport.lockedUntil': new Date(Date.now() + IMPORT_LEASE_MS),
      });
    }
    await save({
      'lastImport.status': IMPORT.DONE,
      'lastImport.counts': total,
      'lastImport.finishedAt': new Date(),
      'lastImport.lockedUntil': null,
    });
    logger.info({ pageId, ...total }, 'Meta page import finished');
  } catch (error) {
    await save({
      'lastImport.status': IMPORT.FAILED,
      'lastImport.counts': total,
      'lastImport.error': String(error.message).slice(0, 500),
      'lastImport.finishedAt': new Date(),
      'lastImport.lockedUntil': null,
    });
    logger.warn({ pageId, code: error.code }, `Meta page import stopped: ${error.message}`);
  }
}

// ---- Disconnecting ----

/**
 * Removes a page's connection and its token. The app stays subscribed, so new leads keep being
 * queued (held as "no brand") and are fetched once the page is connected again.
 */
export async function disconnectPage(actor, pageId, requestInfo) {
  const doc = await getConnection(pageId);
  await MetaPageConnection.deleteOne({ pageId });
  clearConnectionCache(pageId);
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.META_PAGE_DISCONNECT,
    target: { type: 'MetaPageConnection', id: doc._id },
    changes: { pageId: { from: pageId, to: null }, page: { from: doc.pageName ?? pageId, to: null } },
    requestInfo,
  });
}
