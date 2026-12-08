/**
 * Reads Google Ads lead form submissions through the Google Ads API, so every lead form in the
 * configured accounts (including forms created later) reaches the CRM without any setup in the
 * form itself. The form's own lead delivery (e.g. a webhook to Salesforce) keeps working.
 *
 * Every GOOGLE_ADS_POLL_MINUTES the API asks each account for submissions since the last read
 * (with a day of overlap, so nothing falls between two reads or time zones). Each submission is
 * queued like a webhook lead: source "google", the submission id as externalId (so a lead read
 * twice is stored once), ids and names in `payload`, and the answers encrypted in `dataEnc`.
 * The inbound lead worker then adds it to the CRM (google.service.js, processGoogleLead).
 */
import { config } from '#config/env.js';
import { logger } from '#config/logger.js';
import { LEAD_SOURCES } from '#constants/leads.js';
import { encryptField } from '#utils/field-encryption.js';
import { enqueueInboundLead } from '../inbound-lead.service.js';
import { processInboundLeadsSoon } from '../inbound-lead.worker.js';
import { CONNECTION_KEY, GoogleAdsConnection } from './google-ads.connection.model.js';
import { GoogleAdsError } from './google-ads.auth.js';
import { search } from './google-ads.client.js';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
// Each read goes back this far before the previous one (submission times are in the account's
// time zone; a day covers any).
const OVERLAP_MS = DAY;
// The very first read (just after connecting) looks back this far.
const FIRST_LOOKBACK_MS = DAY;
const LOCK_MS = 10 * 60 * 1000;
const FIRST_POLL_DELAY_MS = 15 * 1000;

// ---- Reading submissions ----

/** Date in GAQL's format, "2026-12-08 09:30:00" (UTC; widened by a day by callers). */
const gaqlTime = (date) => date.toISOString().slice(0, 19).replace('T', ' ');

const submissionsQuery = (since, until) =>
  [
    'SELECT lead_form_submission_data.id, lead_form_submission_data.submission_date_time,',
    'lead_form_submission_data.lead_form_submission_fields,',
    'lead_form_submission_data.custom_lead_form_submission_fields,',
    'lead_form_submission_data.campaign, lead_form_submission_data.ad_group,',
    'lead_form_submission_data.ad_group_ad, lead_form_submission_data.asset,',
    'campaign.name, ad_group.name, asset.name, asset.lead_form_asset.headline',
    'FROM lead_form_submission_data',
    `WHERE lead_form_submission_data.submission_date_time >= '${gaqlTime(new Date(since.getTime() - DAY))}'`,
    until
      ? `AND lead_form_submission_data.submission_date_time <= '${gaqlTime(new Date(until.getTime() + DAY))}'`
      : '',
    'ORDER BY lead_form_submission_data.submission_date_time',
  ]
    .filter(Boolean)
    .join(' ');

/** "customers/1/campaigns/22" -> "22"; "customers/1/adGroupAds/22~33" -> "33". */
const lastId = (resourceName) => {
  const last = String(resourceName ?? '')
    .split('/')
    .pop();
  return last ? last.split('~').pop() : undefined;
};

/** "2026-12-05 10:00:00+05:30" -> Date (or null). */
export function parseSubmissionTime(value) {
  if (!value) return null;
  const date = new Date(String(value).trim().replace(' ', 'T'));
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * One API row -> what the queue stores. Ids and names only in `payload`; the person's answers
 * (name, phone, email…) only encrypted, in `dataEnc`.
 */
export function toInboundLead(row, customerId, { history = false } = {}) {
  const data = row.leadFormSubmissionData ?? {};
  const payload = {
    via: 'api',
    customerId,
    campaignId: lastId(data.campaign),
    campaignName: row.campaign?.name,
    adGroupId: lastId(data.adGroup),
    adGroupName: row.adGroup?.name,
    creativeId: lastId(data.adGroupAd),
    formId: lastId(data.asset),
    formName: row.asset?.name || row.asset?.leadFormAsset?.headline,
  };
  if (history) payload.history = true;
  for (const key of Object.keys(payload)) if (payload[key] === undefined) delete payload[key];

  const answers = {
    fields: (data.leadFormSubmissionFields ?? []).map((field) => ({
      type: field.fieldType,
      value: field.fieldValue,
    })),
    custom: (data.customLeadFormSubmissionFields ?? []).map((field) => ({
      question: field.questionText,
      value: field.fieldValue,
    })),
    submitTime: data.submissionDateTime,
  };
  return { externalId: String(data.id), payload, dataEnc: encryptField(JSON.stringify(answers)) };
}

/** Submissions of one account between `since` and `until` (exact, by submission time). */
async function* readSubmissions(customerId, { since, until }) {
  for await (const row of search(customerId, submissionsQuery(since, until))) {
    const data = row.leadFormSubmissionData;
    if (!data?.id) continue;
    const submittedAt = parseSubmissionTime(data.submissionDateTime);
    if (submittedAt && (submittedAt < since || (until && submittedAt > until))) continue;
    yield row;
  }
}

/**
 * Queues every submission of `customerIds` between `since` and `until`.
 * Returns { found, queued, alreadyIn } per account.
 */
export async function syncGoogleAdsLeads({
  since,
  until,
  history = false,
  customerIds = config.google.ads.customerIds,
}) {
  const results = [];
  for (const customerId of customerIds) {
    const tally = { customerId, found: 0, queued: 0, alreadyIn: 0 };
    for await (const row of readSubmissions(customerId, { since, until })) {
      tally.found += 1;
      const queued = await enqueueInboundLead({
        source: LEAD_SOURCES.GOOGLE,
        ...toInboundLead(row, customerId, { history }),
      });
      if (queued) tally.queued += 1;
      else tally.alreadyIn += 1;
    }
    results.push(tally);
  }
  return results;
}

/**
 * Looks at submissions without storing anything (for `npm run google -- check`): how many per
 * campaign and form, and which questions they answer. No answers are returned.
 */
export async function previewGoogleAdsLeads(customerId, { since }) {
  const groups = new Map();
  for await (const row of readSubmissions(customerId, { since })) {
    const { payload } = toInboundLead(row, customerId);
    const data = row.leadFormSubmissionData;
    const key = `${payload.campaignId}|${payload.formId}`;
    const group = groups.get(key) ?? { ...payload, count: 0, fieldTypes: new Set(), customQuestions: 0 };
    group.count += 1;
    for (const field of data.leadFormSubmissionFields ?? []) group.fieldTypes.add(field.fieldType);
    group.customQuestions = Math.max(
      group.customQuestions,
      (data.customLeadFormSubmissionFields ?? []).length,
    );
    groups.set(key, group);
  }
  return [...groups.values()].map((group) => ({ ...group, fieldTypes: [...group.fieldTypes] }));
}

// ---- The regular read ----

/** Takes the read lock if Google Ads is connected and no other read is running. */
function claimPoll(now) {
  return GoogleAdsConnection.findOneAndUpdate(
    {
      key: CONNECTION_KEY,
      refreshTokenEnc: { $ne: null },
      $or: [{ pollLockedUntil: null }, { pollLockedUntil: { $lte: now } }],
    },
    { $set: { pollLockedUntil: new Date(now.getTime() + LOCK_MS) } },
    { returnDocument: 'after' },
  ).lean();
}

/**
 * Reads new submissions from every configured account and queues them. Never throws: problems
 * are logged and kept in the connection's `lastPollError` (shown by `npm run google -- check`).
 * Resolves with { skipped: true } if not connected (or another read is running), else the tally.
 */
export async function pollGoogleAds() {
  const startedAt = new Date();
  const connection = await claimPoll(startedAt);
  if (!connection) return { skipped: true };

  const synced = connection.syncedUntil ?? {};
  const set = { lastPollAt: startedAt, lastPollError: null };
  const results = [];
  let failure = null;

  for (const customerId of config.google.ads.customerIds) {
    const previous = synced[customerId] ? new Date(synced[customerId]) : null;
    const since = previous
      ? new Date(previous.getTime() - OVERLAP_MS)
      : new Date(startedAt.getTime() - FIRST_LOOKBACK_MS);
    try {
      const [result] = await syncGoogleAdsLeads({ since, customerIds: [customerId] });
      results.push(result);
      set[`syncedUntil.${customerId}`] = startedAt;
    } catch (error) {
      failure = error;
      // Nothing more to do this round if the sign-in itself is the problem.
      if (error instanceof GoogleAdsError && error.needsSignIn) break;
    }
  }

  if (failure) {
    const code = typeof failure.code === 'string' ? failure.code : 'UNEXPECTED_ERROR';
    set.lastPollError = { code, message: String(failure.message).slice(0, 500), at: startedAt };
    const log = failure instanceof GoogleAdsError ? logger.warn.bind(logger) : logger.error.bind(logger);
    log(
      { code, err: failure instanceof GoogleAdsError ? undefined : failure },
      `Google Ads read failed: ${failure.message}`,
    );
  }

  await GoogleAdsConnection.updateOne({ key: CONNECTION_KEY }, { $set: { ...set, pollLockedUntil: null } });

  const queued = results.reduce((sum, result) => sum + result.queued, 0);
  if (queued > 0) {
    logger.info({ queued }, 'Google Ads: new leads read');
    processInboundLeadsSoon();
  }
  return { skipped: false, results, error: set.lastPollError };
}

let timer = null;
let firstTimer = null;
let running = null;

function pollSoon() {
  if (running) return running;
  running = pollGoogleAds()
    .catch((error) => logger.error({ err: error }, 'Google Ads read failed'))
    .finally(() => {
      running = null;
    });
  return running;
}

/** Starts the regular read, if the Google Ads API is set up in .env. */
export function startGoogleAdsReader() {
  if (!config.google.ads.configured) return false;
  timer = setInterval(pollSoon, config.google.ads.pollIntervalMs);
  timer.unref();
  firstTimer = setTimeout(pollSoon, FIRST_POLL_DELAY_MS);
  firstTimer.unref();
  return true;
}

export async function stopGoogleAdsReader() {
  clearInterval(timer);
  clearTimeout(firstTimer);
  timer = null;
  firstTimer = null;
  await running;
}
