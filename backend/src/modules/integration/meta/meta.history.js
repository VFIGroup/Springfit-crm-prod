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
import { graphList } from './meta.graph.js';
import { addMetaLead, brandFor, listFormLeads, pageTokenFor } from './meta.service.js';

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

/**
 * Imports every lead submitted in [since, until) on the pages in META_PAGE_BRANDS.
 * Yields { pageId, form, counts } after each form that had leads in the range.
 *
 * @param {object} range
 * @param {Date} range.since
 * @param {Date} range.until  when the CRM started receiving this source's leads live
 */
export async function* importMetaHistory({ since, until }) {
  const filtering = JSON.stringify([
    { field: 'time_created', operator: 'GREATER_THAN', value: Math.floor(since.getTime() / 1000) - 1 },
    { field: 'time_created', operator: 'LESS_THAN', value: Math.floor(until.getTime() / 1000) },
  ]);

  for (const pageId of config.meta.pageBrands.keys()) {
    const token = await pageTokenFor(pageId);
    for await (const form of graphList(`${pageId}/leadgen_forms`, {
      token,
      params: { fields: 'id,name', limit: '100' },
    })) {
      const formId = String(form.id);
      const brand = brandFor(pageId, formId);
      const counts = emptyCounts();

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
      }
      if (counts.found > 0) yield { pageId, form, counts };
    }
  }
}
