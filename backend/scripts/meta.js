/**
 * Meta lead ads: setup checks and day-to-day tools.
 *
 *   npm run meta -- check                     Is everything set up? (token, permissions, pages, forms, brands)
 *   npm run meta -- subscribe                 Turn on lead notifications for every page in META_PAGE_BRANDS
 *   npm run meta -- status                    What has come in, and what is stuck (and why)
 *   npm run meta -- retry                     Try stuck leads again now
 *   npm run meta -- sync --since 2026-12-01   Fetch leads Meta has that the CRM missed (Meta keeps 90 days)
 *   npm run meta -- history --until 2026-12-03 [--since 2026-09-08]
 *                                             Import older leads as History leads (default: all 90 days)
 */
import { parseArgs } from 'node:util';
import { config } from '#config/env.js';
import { LEAD_SOURCES } from '#constants/leads.js';
import { INBOUND_LEAD_STATUSES as STATUS, InboundLead } from '#modules/integration/inbound-lead.model.js';
import { enqueueInboundLead } from '#modules/integration/inbound-lead.service.js';
import { drainInboundLeads } from '#modules/integration/inbound-lead.worker.js';
import { graphGet, graphList, graphPost } from '#modules/integration/meta/meta.graph.js';
import { importMetaHistory } from '#modules/integration/meta/meta.history.js';
import { brandFor, pageTokenFor } from '#modules/integration/meta/meta.service.js';
import { fail, withDatabase } from './cli.js';

const USAGE =
  'npm run meta -- <check | subscribe | status | retry | sync --since YYYY-MM-DD | history --until YYYY-MM-DD>';
const REQUIRED_SCOPES = [
  'leads_retrieval',
  'pages_manage_metadata',
  'pages_show_list',
  'pages_read_engagement',
];

const ok = (text) => console.log(`  ✔ ${text}`);
const bad = (text) => console.log(`  ✖ ${text}`);
const info = (text) => console.log(`    ${text}`);
const heading = (text) => console.log(`\n${text}`);
const formatDate = (date) => (date ? new Date(date).toLocaleString() : '-');

function requireToken() {
  if (!config.meta.webhookEnabled || !config.meta.accessToken) {
    throw new Error('Set META_APP_SECRET, META_VERIFY_TOKEN and META_ACCESS_TOKEN in backend/.env first.');
  }
}

/** Pages to work with: META_PAGE_BRANDS. */
function mappedPages() {
  if (config.meta.pageBrands.size === 0)
    throw new Error('META_PAGE_BRANDS is empty: add your Facebook page id(s).');
  return [...config.meta.pageBrands.keys()];
}

// ---- check ----

async function check() {
  const { webhookEnabled, accessToken, pageBrands, formBrands, graphVersion } = config.meta;

  heading('Settings (backend/.env)');
  (webhookEnabled ? ok : bad)('META_APP_SECRET and META_VERIFY_TOKEN');
  (accessToken ? ok : bad)('META_ACCESS_TOKEN');
  (pageBrands.size > 0 ? ok : bad)(`META_PAGE_BRANDS (${pageBrands.size} page(s))`);
  if (formBrands.size > 0) ok(`META_FORM_BRANDS (${formBrands.size} form(s))`);
  info(`Graph API ${graphVersion}`);
  requireToken();

  heading('Access token');
  let app;
  try {
    app = await graphGet('app', { params: { fields: 'id,name' } });
    ok(`Belongs to the Meta app "${app.name}" (${app.id})`);
  } catch (error) {
    bad(`Meta rejected it: ${error.message}`);
    bad('Check that META_ACCESS_TOKEN and META_APP_SECRET belong to the same Meta app.');
    return;
  }
  try {
    const { data } = await graphGet('debug_token', {
      token: `${app.id}|${config.meta.appSecret}`,
      proof: false,
      params: { input_token: accessToken },
    });
    (data.is_valid ? ok : bad)(`Type ${data.type ?? 'unknown'}, ${data.is_valid ? 'valid' : 'NOT valid'}`);
    (data.expires_at ? bad : ok)(
      data.expires_at
        ? `Expires ${formatDate(data.expires_at * 1000)}: use a System User token that never expires`
        : 'Never expires',
    );
    const scopes = new Set(data.scopes ?? []);
    for (const scope of REQUIRED_SCOPES) (scopes.has(scope) ? ok : bad)(`Permission ${scope}`);
  } catch (error) {
    bad(`Could not inspect the token: ${error.message}`);
  }

  for (const [pageId, brand] of pageBrands) {
    heading(`Page ${pageId} → ${brand}`);
    try {
      const token = await pageTokenFor(pageId);
      const page = await graphGet(pageId, { token, params: { fields: 'name' } });
      ok(`"${page.name}"`);

      const { data: apps = [] } = await graphGet(`${pageId}/subscribed_apps`, { token });
      const fields = apps.find((subscribed) => subscribed.id === app.id)?.subscribed_fields ?? [];
      if (fields.includes('leadgen')) ok('Sends new leads to this app');
      else bad('Not sending leads to this app yet: run  npm run meta -- subscribe');

      const forms = [];
      for await (const form of graphList(`${pageId}/leadgen_forms`, {
        token,
        params: { fields: 'id,name,status,created_time', limit: '100' },
      })) {
        forms.push(form);
      }
      if (forms.length === 0) {
        info('No lead forms on this page');
        continue;
      }
      const active = forms.filter((form) => form.status === 'ACTIVE').length;
      ok(`${forms.length} lead form(s), ${active} active. Newest:`);
      // Pages can have hundreds of forms: show the newest few, plus any with their own brand.
      forms.sort((a, b) => String(b.created_time ?? '').localeCompare(String(a.created_time ?? '')));
      const shown = forms.filter((form, index) => index < 5 || formBrands.has(form.id));
      for (const form of shown) {
        info(`Form ${form.id}  ${form.status ?? ''}  "${form.name}"  → ${brandFor(pageId, form.id)}`);
      }
      if (forms.length > shown.length) info(`… and ${forms.length - shown.length} more`);
    } catch (error) {
      bad(error.message);
    }
  }

  heading('Webhook (Meta app dashboard → Webhooks → Page → leadgen)');
  info('Callback URL:  https://<your API domain>/api/v1/webhooks/meta');
  info('Verify token:  the value of META_VERIFY_TOKEN');
  console.log();
}

// ---- subscribe ----

async function subscribe() {
  requireToken();
  heading('Subscribing pages to lead notifications');
  for (const pageId of mappedPages()) {
    try {
      const token = await pageTokenFor(pageId);
      await graphPost(`${pageId}/subscribed_apps`, { token, params: { subscribed_fields: 'leadgen' } });
      ok(`Page ${pageId}`);
    } catch (error) {
      bad(`Page ${pageId}: ${error.message}`);
      process.exitCode = 1;
    }
  }
  console.log();
}

// ---- status ----

async function printStatus() {
  const counts = await InboundLead.aggregate([
    { $match: { source: LEAD_SOURCES.META } },
    { $group: { _id: '$status', count: { $sum: 1 } } },
  ]);
  const byStatus = Object.fromEntries(counts.map(({ _id, count }) => [_id, count]));
  heading('Meta leads received (last 90 days, plus anything still stuck)');
  for (const status of Object.values(STATUS)) info(`${status.padEnd(11)} ${byStatus[status] ?? 0}`);

  const stuck = await InboundLead.find({
    source: LEAD_SOURCES.META,
    status: { $in: [STATUS.PENDING, STATUS.FAILED] },
    error: { $ne: null },
  })
    .sort({ updatedAt: -1 })
    .limit(15)
    .lean();
  if (stuck.length > 0) {
    heading('Waiting or failed');
    for (const item of stuck) {
      const when = item.status === STATUS.PENDING ? `next try ${formatDate(item.nextAttemptAt)}` : 'gave up';
      bad(`Lead ${item.externalId}: ${item.status}, ${item.attempts} attempt(s), ${when}`);
      info(`${item.error.code}: ${item.error.message}`);
    }
  }

  const recent = await InboundLead.find({
    source: LEAD_SOURCES.META,
    status: { $in: [STATUS.DONE, STATUS.IGNORED] },
  })
    .sort({ processedAt: -1 })
    .limit(5)
    .lean();
  if (recent.length > 0) {
    heading('Latest processed');
    for (const item of recent) {
      ok(`Lead ${item.externalId}: ${item.outcome ?? item.status} (${formatDate(item.processedAt)})`);
      if (item.note) info(item.note);
    }
  }
  console.log();
}

// ---- retry ----

async function retry() {
  const { modifiedCount } = await InboundLead.updateMany(
    { source: LEAD_SOURCES.META, status: { $in: [STATUS.PENDING, STATUS.FAILED] } },
    { $set: { status: STATUS.PENDING, nextAttemptAt: new Date(), attempts: 0 } },
  );
  heading(`${modifiedCount} lead(s) queued again. Processing…`);
  await drainInboundLeads();
  await printStatus();
}

// ---- sync ----

async function sync(sinceText) {
  requireToken();
  const since = sinceText
    ? new Date(`${sinceText}T00:00:00`)
    : new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  if (Number.isNaN(since.getTime()))
    throw new Error(`--since must be a date like 2026-12-01\n\nUsage: ${USAGE}`);
  const filtering = JSON.stringify([
    { field: 'time_created', operator: 'GREATER_THAN', value: Math.floor(since.getTime() / 1000) },
  ]);

  heading(`Looking for leads since ${since.toLocaleDateString()}`);
  let found = 0;
  let queued = 0;
  for (const pageId of mappedPages()) {
    const token = await pageTokenFor(pageId);
    for await (const form of graphList(`${pageId}/leadgen_forms`, {
      token,
      params: { fields: 'id,name', limit: '100' },
    })) {
      let formCount = 0;
      for await (const lead of graphList(`${form.id}/leads`, {
        token,
        params: { fields: 'id', limit: '100', filtering },
      })) {
        formCount += 1;
        const isNew = await enqueueInboundLead({
          source: LEAD_SOURCES.META,
          externalId: String(lead.id),
          payload: { pageId, formId: String(form.id) },
        });
        if (isNew) queued += 1;
      }
      found += formCount;
      info(`Page ${pageId}, form "${form.name}": ${formCount} lead(s)`);
    }
  }
  ok(`${found} lead(s) found, ${queued} not seen before. Processing…`);
  await drainInboundLeads();
  await printStatus();
}

// ---- history ----

const DAY_MS = 24 * 60 * 60 * 1000;
// Meta keeps leads for 90 days.
const META_RETENTION_DAYS = 90;

function parseDay(text, name) {
  const date = new Date(`${text}T00:00:00`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text ?? '') || Number.isNaN(date.getTime()))
    throw new Error(`--${name} must be a date like 2026-12-03\n\nUsage: ${USAGE}`);
  return date;
}

async function history(sinceText, untilText) {
  requireToken();
  if (!untilText) {
    throw new Error(
      '--until is required: the day the CRM started receiving Meta leads live. Leads before it become History.',
    );
  }
  const until = parseDay(untilText, 'until');
  const since = sinceText
    ? parseDay(sinceText, 'since')
    : new Date(Date.now() - META_RETENTION_DAYS * DAY_MS);
  if (since >= until) throw new Error('--since must be before --until');

  heading(`Importing Meta leads from ${since.toLocaleString()} to ${until.toLocaleString()} as History`);
  const total = { found: 0, added: 0, merged: 0, alreadyIn: 0, ignored: 0, failed: 0, retrying: 0 };
  for await (const { pageId, form, counts } of importMetaHistory({ since, until })) {
    for (const key of Object.keys(total)) total[key] += counts[key];
    const extra = [
      counts.merged && `${counts.merged} merged`,
      counts.alreadyIn && `${counts.alreadyIn} already received`,
      counts.ignored && `${counts.ignored} test`,
      counts.failed && `${counts.failed} failed`,
      counts.retrying && `${counts.retrying} to retry`,
    ].filter(Boolean);
    info(
      `Page ${pageId}, "${form.name}": ${counts.found} found, ${counts.added} added${extra.length ? `, ${extra.join(', ')}` : ''}`,
    );
  }

  heading('Done');
  ok(`${total.found} lead(s) found in that period`);
  ok(`${total.added} added to History`);
  if (total.merged)
    ok(`${total.merged} were earlier enquiries from people already in the CRM: added to their timeline`);
  if (total.alreadyIn) ok(`${total.alreadyIn} were already received before: skipped`);
  if (total.ignored) ok(`${total.ignored} test lead(s) skipped`);
  if (total.retrying)
    info(`${total.retrying} hit a temporary problem: the server retries them automatically`);
  if (total.failed) bad(`${total.failed} couldn't be added (see "Waiting or failed" below)`);
  await printStatus();
}

// ---- main ----

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { since: { type: 'string' }, until: { type: 'string' } },
});
const [command] = positionals;

const COMMANDS = {
  check: () => check(),
  subscribe: () => subscribe(),
  status: () => withDatabase(printStatus),
  retry: () => withDatabase(retry),
  sync: () => withDatabase(() => sync(values.since)),
  history: () => withDatabase(() => history(values.since, values.until)),
};

if (!COMMANDS[command]) {
  fail(`Unknown command "${command ?? ''}".\n\nUsage: ${USAGE}`);
} else {
  try {
    await COMMANDS[command]();
  } catch (error) {
    fail(error.message);
  }
}
