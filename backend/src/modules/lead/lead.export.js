/**
 * CSV export of leads.
 *
 * Safety rules:
 *  - same scope filter as the list (you can only export what you can see)
 *  - capped at LEAD_EXPORT_MAX_ROWS rows
 *  - the audit entry (who, why, which filters, how many rows) is written BEFORE any data is sent,
 *    so an export can never happen unlogged
 *  - contact details follow the same masking as the screen
 *  - cells are escaped against spreadsheet formula injection ("=HYPERLINK(...)" in a lead's name)
 */
import { once } from 'node:events';
import { config } from '#config/env.js';
import { LEAD_BRANDS, LEAD_SOURCE_INFO, LEAD_STATUS_INFO } from '#constants/leads.js';
import { AUDIT_ACTIONS } from '#modules/audit/audit-log.model.js';
import { recordAudit } from '#modules/audit/audit.service.js';
import { LEAD_LIST_POPULATE } from './lead.access.js';
import { Lead } from './lead.model.js';
import { canSeeFullContact, toLeadDTO } from './lead.serializer.js';
import { buildLeadFilter, sortFor } from './lead.service.js';

const labelFrom = (list) => Object.fromEntries(list.map((item) => [item.key, item.label]));
const BRAND_LABEL = labelFrom(LEAD_BRANDS);
const SOURCE_LABEL = labelFrom(LEAD_SOURCE_INFO);
const STATUS_LABEL = labelFrom(LEAD_STATUS_INFO);

const COLUMNS = [
  ['Name', (lead) => lead.name],
  ['Phone', (lead) => lead.phone],
  ['Email', (lead) => lead.email],
  ['Brand', (lead) => BRAND_LABEL[lead.brand] ?? lead.brand],
  ['Type', (lead) => (lead.leadType === 'hotel' ? 'Hotel' : 'Retail')],
  ['Source', (lead) => SOURCE_LABEL[lead.source] ?? lead.source],
  ['Campaign', (lead) => lead.campaign?.name],
  ['Ad set', (lead) => lead.campaign?.adSetName],
  ['Ad', (lead) => lead.campaign?.adName],
  ['Form', (lead) => lead.campaign?.formName],
  ['Interest', (lead) => lead.interest],
  ['City', (lead) => lead.city],
  ['Pincode', (lead) => lead.pincode],
  ['Status', (lead) => STATUS_LABEL[lead.status] ?? lead.status],
  ['Calls', (lead) => lead.callAttempts],
  ['Next follow-up', (lead) => (lead.nextFollowUpAt ? new Date(lead.nextFollowUpAt).toISOString() : '')],
  ['Owner', (lead) => lead.assignedTo?.name],
  ['Team', (lead) => lead.team?.name],
  ['Region', (lead) => lead.region?.name],
  ['Enquiries', (lead) => lead.enquiryCount],
  ['Received at', (lead) => (lead.receivedAt ? new Date(lead.receivedAt).toISOString() : '')],
];

const FORMULA_START = /^[=+\-@\t\r]/;

/** One CSV cell: quoted, quotes doubled, formulas neutralised with a leading apostrophe. */
export function csvCell(value) {
  if (value === null || value === undefined) return '""';
  let text = String(value).replace(/\r?\n/g, ' ');
  if (FORMULA_START.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

const csvRow = (cells) => `${cells.map(csvCell).join(',')}\r\n`;

/** Counts and audits the export. Returns what the controller needs to stream it. */
export async function prepareExport(actor, { filters, reason }, requestInfo) {
  const maxRows = config.leads.exportMaxRows;
  const filter = buildLeadFilter(actor, filters);
  const total = await Lead.countDocuments(filter, { limit: maxRows + 1 });
  const rowCount = Math.min(total, maxRows);

  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.LEAD_EXPORT,
    target: { type: 'lead' },
    changes: {
      reason,
      rowCount,
      truncated: total > maxRows,
      fullContact: canSeeFullContact(actor),
      filters: JSON.parse(JSON.stringify(filters)),
    },
    requestInfo,
  });

  return { filter, sort: sortFor(filters.sort, filters.view), rowCount, truncated: total > maxRows, maxRows };
}

/** Streams the CSV, respecting back-pressure so a slow client doesn't buffer it all in memory. */
export async function streamExport(res, actor, { filter, sort, rowCount }) {
  // BOM so Excel opens UTF-8 names (e.g. Hindi) correctly.
  res.write(`\uFEFF${csvRow(COLUMNS.map(([header]) => header))}`);
  if (rowCount === 0) return;

  const cursor = Lead.find(filter).sort(sort).limit(rowCount).populate(LEAD_LIST_POPULATE).lean().cursor();
  try {
    for await (const lead of cursor) {
      // The browser went away (cancelled download): stop reading from the database.
      if (res.destroyed) break;
      const dto = toLeadDTO(lead, actor, { detail: true });
      if (!res.write(csvRow(COLUMNS.map(([, read]) => read(dto))))) {
        await Promise.race([once(res, 'drain'), once(res, 'close')]);
      }
    }
  } finally {
    await cursor.close();
  }
}
