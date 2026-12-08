/**
 * Imports older Meta leads (Meta keeps 90 days) as History leads: kept out of the working views,
 * queues and waiting alerts, and shown in the Leads page's History view.
 *
 * Leads are read 100 at a time with their answers, instead of one Graph API call per lead, and
 * each goes through the inbound lead records like a webhook lead: anything the CRM has already
 * received is skipped, so running an import twice is safe. If it stops half-way, the worker
 * finishes the leads it had started (as History leads, via `payload.history`).
 */
import { config } from '#config/env.js';
import { LEAD_SOURCES } from '#constants/leads.js';
import { INTAKE_OUTCOMES } from '#modules/lead/lead-intake.service.js';
import { INBOUND_LEAD_STATUSES as STATUS } from '../inbound-lead.model.js';
import { InboundLeadError } from '../inbound-lead.service.js';
import { recordAndProcessInboundLead } from '../inbound-lead.worker.js';
import { graphList, graphUsage, MetaGraphError } from './meta.graph.js';
import {
  addMetaLead,
  explainConnectedPageError,
  explainGraphError,
  listFormLeads,
  pageTokenFor,
  resolveBrand,
} from './meta.service.js';
import { connectionFor } from './meta-page-tokens.js';

const emptyCounts = () => ({
  found: 0,
  added: 0,
  merged: 0,
  alreadyIn: 0,
  ignored: 0,
  failed: 0,
  retrying: 0,
});

/** Adds one result to the counts. `result` is null when the lead was already in the CRM. */
function tally(counts, result) {
  counts.found += 1;
  if (!result) counts.alreadyIn += 1;
  else if (result.status === STATUS.DONE) {
    if (result.outcome === INTAKE_OUTCOMES.CREATED) counts.added += 1;
    else if (result.outcome === INTAKE_OUTCOMES.MERGED) counts.merged += 1;
    else counts.alreadyIn += 1;
  } else if (result.status === STATUS.IGNORED) counts.ignored += 1;
  else if (result.status === STATUS.FAILED) counts.failed += 1;
  else counts.retrying += 1;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// Above this share of a Meta rate limit, the import slows down so live leads keep flowing.
const SLOW_DOWN_AT_PERCENT = 75;
const MAX_PAUSE_MS = 60 * 1000;
// A form whose read is throttled is retried (from the start: leads already in are skipped).
const MAX_RATE_LIMIT_RETRIES = 5;

/** Waits a little when Meta reports we're close to a rate limit. */
async function easeOff() {
  const percent = graphUsage();
  if (percent >= SLOW_DOWN_AT_PERCENT) {
    await sleep(Math.min(MAX_PAUSE_MS, (percent - SLOW_DOWN_AT_PERCENT + 1) * 2000));
  }
}

const isRateLimited = (error) =>
  error?.code === 'META_RATE_LIMITED' || (error instanceof MetaGraphError && error.isRateLimit);

/**
 * Imports every lead submitted in [since, until) on the given pages (default: the pages in
 * META_PAGE_BRANDS). Pages connected through Facebook Login are read with their own token.
 * Yields { pageId, form, counts } after each form that had leads in the range.
 *
 * @param {object} range
 * @param {Date} range.since
 * @param {Date} range.until  when the CRM started receiving this page's leads live
 * @param {string[]} [range.pageIds]
 * @param {(ms: number) => Promise<void>} [range.wait]  how to wait when throttled (tests)
 */
export async function* importMetaHistory({ since, until, pageIds, wait = sleep }) {
  const filtering = JSON.stringify([
    { field: 'time_created', operator: 'GREATER_THAN', value: Math.floor(since.getTime() / 1000) - 1 },
    { field: 'time_created', operator: 'LESS_THAN', value: Math.floor(until.getTime() / 1000) },
  ]);

  for (const pageId of pageIds ?? config.meta.pageBrands.keys()) {
    const connection = await connectionFor(pageId);
    const token = await pageTokenFor(pageId);
    const forms = [];
    try {
      for await (const form of graphList(`${pageId}/leadgen_forms`, {
        token,
        params: { fields: 'id,name', limit: '100' },
      })) {
        forms.push(form);
      }
    } catch (error) {
      if (connection) throw await explainConnectedPageError(pageId, explainGraphError(error, pageId));
      throw explainGraphError(error, pageId);
    }

    for (const form of forms) {
      const formId = String(form.id);
      const brand = await resolveBrand(pageId, formId);
      let counts;

      for (let attempt = 0; ; attempt += 1) {
        counts = emptyCounts();
        try {
          for await (const metaLead of listFormLeads(formId, { pageId, token, filtering })) {
            const result = await recordAndProcessInboundLead(
              {
                source: LEAD_SOURCES.META,
                externalId: String(metaLead.id),
                payload: { pageId, formId, history: true },
              },
              () => {
                if (!brand) {
                  throw new InboundLeadError('BRAND_NOT_MAPPED', `No brand set for Facebook page ${pageId}.`);
                }
                return addMetaLead(metaLead, { brand, formName: form.name, history: true });
              },
            );
            tally(counts, result);
            if (counts.found % 100 === 0) await easeOff();
          }
          break;
        } catch (error) {
          if (isRateLimited(error) && attempt < MAX_RATE_LIMIT_RETRIES) {
            await wait(error.retryAfterMs ?? MAX_PAUSE_MS);
            continue;
          }
          if (connection) throw await explainConnectedPageError(pageId, error);
          throw error;
        }
      }
      if (counts.found > 0) yield { pageId, form, counts };
    }
  }
}
