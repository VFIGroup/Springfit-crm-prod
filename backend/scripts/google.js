/**
 * Google Ads lead forms: setup and day-to-day tools.
 *
 *   npm run google -- connect      Sign the CRM in to Google Ads (once). Prints a link to open.
 *   npm run google -- check        Is it set up? Reads the last 30 days of leads WITHOUT saving
 *                                  anything: counts per campaign and form, and the brand each gets
 *   npm run google -- sync --since 2026-11-01 [--until 2026-12-01] [--history]
 *                                  Bring in older leads now (--history: into the History tab)
 *   npm run google -- status       What has come in, and what is stuck (and why)
 *   npm run google -- retry        Try stuck leads again now (e.g. after fixing a brand rule)
 *   npm run google -- disconnect   Sign the CRM out of Google Ads
 */
import { createServer } from 'node:http';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { config } from '#config/env.js';
import { LEAD_BRANDS, LEAD_SOURCES } from '#constants/leads.js';
import {
  disconnect,
  finishSignIn,
  readRedirect,
  startSignIn,
} from '#modules/integration/google/google-ads.auth.js';
import {
  formatCustomerId,
  getCustomer,
  listAccessibleCustomers,
} from '#modules/integration/google/google-ads.client.js';
import {
  CONNECTION_KEY,
  GoogleAdsConnection,
} from '#modules/integration/google/google-ads.connection.model.js';
import { previewGoogleAdsLeads, syncGoogleAdsLeads } from '#modules/integration/google/google-ads.reader.js';
import { googleBrandFor } from '#modules/integration/google/google.service.js';
import { drainInboundLeads } from '#modules/integration/inbound-lead.worker.js';
import { fail, withDatabase } from './cli.js';
import { bad, formatDate, heading, info, ok, printInboundStatus, retryInbound } from './inbound-tools.js';

const USAGE = 'npm run google -- <connect | check | sync | status | retry | disconnect>';
const WEBHOOK_PATH = '/api/v1/webhooks/google';
const DEFAULT_PORT = 8765;
const DAY = 24 * 60 * 60 * 1000;
const WAIT_FOR_SIGN_IN_MS = 15 * 60 * 1000;

const { positionals, values: flags } = parseArgs({
  allowPositionals: true,
  options: {
    code: { type: 'string' },
    port: { type: 'string' },
    since: { type: 'string' },
    until: { type: 'string' },
    history: { type: 'boolean', default: false },
  },
});

// ---- connect ----

/**
 * Waits for Google to send the browser back: either to a small local page (when the browser is
 * on this computer), or for the person to paste the address from the browser (when it isn't, e.g.
 * on the server over SSH: the page then "can't be reached", but its address has the code).
 */
function waitForRedirect(port) {
  return new Promise((resolve, reject) => {
    let server = null;
    let prompt = null;
    const timeout = setTimeout(
      () => done(null, new Error('No sign-in within 15 minutes. Run connect again.')),
      WAIT_FOR_SIGN_IN_MS,
    );

    function done(result, error) {
      clearTimeout(timeout);
      server?.close();
      prompt?.close();
      if (error) reject(error);
      else resolve(result);
    }

    server = createServer((req, res) => {
      const result = readRedirect(req.url);
      if (!result.code && !result.error) {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(
        '<p style="font:16px system-ui;margin:3rem">Done. You can close this tab and go back to the terminal.</p>',
      );
      done(result);
    });
    server.on('error', () => {
      server = null; // Port in use: pasting the address still works.
    });
    server.listen(port, '127.0.0.1');

    if (process.stdin.isTTY) {
      prompt = createInterface({ input: process.stdin, output: process.stdout });
      prompt.question('\n  Or paste the address here and press Enter: ', (answer) =>
        done(readRedirect(answer)),
      );
    }
  });
}

async function connect() {
  if (!config.google.ads.clientId) {
    throw new Error('Set GOOGLE_ADS_CLIENT_ID and GOOGLE_ADS_CLIENT_SECRET in backend/.env first.');
  }
  if (flags.code) {
    await finishSignIn(readRedirect(flags.code));
    return afterConnect();
  }

  const port = Number(flags.port ?? DEFAULT_PORT);
  const link = await startSignIn({ redirectUri: `http://127.0.0.1:${port}` });
  heading(
    '1. Open this link in a browser, sign in with the Google account that has access to Google Ads, and click Allow:',
  );
  console.log(`\n${link}\n`);
  info('2. Google then opens a 127.0.0.1 page. On this computer that page says "Done".');
  info('   On another computer it says "can\'t be reached": that is fine, copy its full address.');

  if (!process.stdin.isTTY) {
    info('3. Waiting for the browser… (or, from another computer, run:');
    info('   npm run google -- connect --code "<the full 127.0.0.1 address>")');
  }
  await finishSignIn(await waitForRedirect(port));
  return afterConnect();
}

async function afterConnect() {
  heading('Connected');
  ok('Google Ads sign-in stored (encrypted).');
  await checkAccounts();
  console.log();
}

// ---- check ----

/** Which configured accounts the sign-in can read. */
async function checkAccounts() {
  const accessible = await listAccessibleCustomers();
  heading('Google Ads accounts');
  if (config.google.ads.customerIds.length === 0) {
    bad('GOOGLE_ADS_CUSTOMER_IDS is not set. Accounts this sign-in can open:');
  }
  for (const customerId of config.google.ads.customerIds) {
    try {
      const customer = await getCustomer(customerId);
      ok(
        `${formatCustomerId(customerId)}  ${customer?.name ?? ''}${customer?.timeZone ? `  (${customer.timeZone})` : ''}`,
      );
    } catch (error) {
      bad(`${formatCustomerId(customerId)}: ${error.code ?? ''} ${error.message}`);
    }
  }
  const others = accessible.filter((id) => !config.google.ads.customerIds.includes(id));
  if (others.length > 0) {
    info(`Also open to this sign-in (not read): ${others.map(formatCustomerId).join(', ')}`);
  }
}

async function check() {
  const { ads, webhookEnabled, formBrands, campaignBrands, accountBrands } = config.google;

  heading('Settings (backend/.env)');
  (ads.clientId ? ok : bad)(
    ads.clientId ? 'GOOGLE_ADS_CLIENT_ID / SECRET' : 'GOOGLE_ADS_CLIENT_ID / SECRET are not set',
  );
  (ads.customerIds.length > 0 ? ok : bad)(
    ads.customerIds.length > 0
      ? `GOOGLE_ADS_CUSTOMER_IDS: ${ads.customerIds.map(formatCustomerId).join(', ')}`
      : 'GOOGLE_ADS_CUSTOMER_IDS is not set (e.g. 458-972-3823)',
  );
  info(`API ${ads.apiVersion}, reads every ${ads.pollIntervalMs / 60000} min`);
  for (const [label, map] of [
    ['GOOGLE_FORM_BRANDS', formBrands],
    ['GOOGLE_CAMPAIGN_BRANDS', campaignBrands],
    ['GOOGLE_ACCOUNT_BRANDS', accountBrands],
  ]) {
    if (map.size > 0) ok(`${label}: ${[...map].map(([id, brand]) => `${id}=${brand}`).join(', ')}`);
  }

  const connection = await GoogleAdsConnection.findOne({ key: CONNECTION_KEY }).lean();
  heading('Connection');
  if (!connection?.refreshTokenEnc) {
    bad('Not connected yet: run  npm run google -- connect');
    console.log();
    return;
  }
  ok(`Connected ${formatDate(connection.connectedAt)}`);
  if (connection.lastPollAt) info(`Last read: ${formatDate(connection.lastPollAt)}`);
  if (connection.lastPollError)
    bad(`Last read failed: ${connection.lastPollError.code}: ${connection.lastPollError.message}`);

  await checkAccounts();

  // Dry run: read, never store. Names and counts only, no answers.
  const since = new Date(Date.now() - 30 * DAY);
  heading('Leads in the last 30 days (dry run: nothing is saved)');
  for (const customerId of ads.customerIds) {
    let groups;
    try {
      groups = await previewGoogleAdsLeads(customerId, { since });
    } catch (error) {
      bad(`${formatCustomerId(customerId)}: ${error.code ?? ''} ${error.message}`);
      continue;
    }
    const total = groups.reduce((sum, group) => sum + group.count, 0);
    ok(`${formatCustomerId(customerId)}: ${total} lead(s)`);
    for (const group of groups) {
      const brand = googleBrandFor(group);
      const where = `${group.campaignName ?? 'campaign'} (${group.campaignId}) / ${group.formName ?? 'form'} (${group.formId})`;
      (brand ? info : bad)(
        `${String(group.count).padStart(4)}  ${where}  →  ${brand ?? 'NO BRAND (add a rule)'}`,
      );
      info(
        `      answers: ${group.fieldTypes.join(', ') || '-'}${group.customQuestions ? ` + ${group.customQuestions} own question(s)` : ''}`,
      );
    }
  }

  if (webhookEnabled) {
    heading('Optional webhook URL for each brand (only for forms set up to call it)');
    for (const brand of LEAD_BRANDS)
      info(`${brand.label.padEnd(20)} ${config.clientUrl}${WEBHOOK_PATH}/${brand.key}`);
  }
  console.log();
}

// ---- sync ----

const syncArgs = z
  .object({
    since: z.iso.date({ error: 'use YYYY-MM-DD' }),
    until: z.iso.date({ error: 'use YYYY-MM-DD' }).optional(),
  })
  .refine((args) => !args.until || args.until > args.since, {
    message: '--until must be after --since',
    path: ['until'],
  });

async function sync() {
  const parsed = syncArgs.safeParse({ since: flags.since, until: flags.until });
  if (!parsed.success) {
    const problems = parsed.error.issues.map((issue) => `  --${issue.path.join('.')}: ${issue.message}`);
    throw new Error(
      `Invalid arguments:\n${problems.join('\n')}\n\nUsage: npm run google -- sync --since YYYY-MM-DD [--until YYYY-MM-DD] [--history]`,
    );
  }
  const since = new Date(`${parsed.data.since}T00:00:00`);
  const until = parsed.data.until ? new Date(`${parsed.data.until}T00:00:00`) : undefined;

  heading(
    `Reading Google Ads leads from ${since.toDateString()}${until ? ` to ${until.toDateString()}` : ''}${flags.history ? ' into History' : ''}…`,
  );
  const results = await syncGoogleAdsLeads({ since, until, history: flags.history });
  for (const result of results) {
    ok(
      `${formatCustomerId(result.customerId)}: ${result.found} found, ${result.queued} new, ${result.alreadyIn} already received`,
    );
  }
  heading('Adding them to the CRM…');
  await drainInboundLeads();
  await printInboundStatus(LEAD_SOURCES.GOOGLE, 'Google');
}

// ---- disconnect ----

async function disconnectCommand() {
  const { wasConnected, revoked } = await disconnect();
  heading('Disconnected');
  if (!wasConnected) info('It was not connected.');
  else
    (revoked ? ok : bad)(
      revoked
        ? 'Sign-in revoked at Google and deleted.'
        : 'Deleted here (Google could not be reached to revoke it).',
    );
  console.log();
}

const COMMANDS = {
  connect: () => withDatabase(connect),
  check: () => withDatabase(check),
  sync: () => withDatabase(sync),
  status: () => withDatabase(() => printInboundStatus(LEAD_SOURCES.GOOGLE, 'Google')),
  retry: () => withDatabase(() => retryInbound(LEAD_SOURCES.GOOGLE, 'Google')),
  disconnect: () => withDatabase(disconnectCommand),
};

const [command] = positionals;
if (!COMMANDS[command]) {
  fail(`Unknown command "${command ?? ''}".\n\nUsage: ${USAGE}`);
} else {
  try {
    await COMMANDS[command]();
  } catch (error) {
    fail(error.message);
  }
}
