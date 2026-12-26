/**
 * Audiences for campaigns, through one interface (docs/whatsapp-campaigns.md → "Integration
 * contract: audience"). The Audience & Segments module owns contacts, segments, CSV/Excel
 * imports, tags, consent and suppression records, audience resolution and deduplication.
 * Campaigns never keep their own audience or consent data: they ask this provider, and freeze
 * the answer into their send list (WhatsAppCampaignRecipient) only to send it safely.
 *
 * AudienceProvider:
 *   id, mock
 *   capabilities()                                   -> { sources, leadFilters, imports: { formats, maxRows, maxBytes } }
 *   listSegments(actor, { brand })                   -> [{ id, name, description }]
 *   searchLeads(actor, { brand, q, limit })          -> [{ id, name, phoneMasked, city, status }]
 *   importFile(actor, { brand, filename, mimeType, buffer, consentConfirmed })
 *                                                    -> { importId, filename, rows, valid, invalid, duplicates,
 *                                                         columns, consentColumn, expiresAt, problems }
 *   resolve(actor, { brand, purpose, selection, limit })
 *                                                    -> { total, recipients: AudienceRecipient[],
 *                                                         excluded: { reason: count }, columns }
 *   checkEligibility({ brand, purpose, recipients: [{ phoneHash, lead, contactRef, consent }] })
 *                                                    -> Map<phoneHash, { eligible, reason }>
 *   recordSignal({ brand, phoneHash, signal, source, at })   signal: marketing_stopped | undeliverable
 *
 * AudienceRecipient: { phone (E.164), phoneHash, lead, contactRef, origin, consent,
 *                      attributes: { name, firstName, city, product, executive }, columns: { name: value } }
 * Selection: { leadFilters: { city, state, status[], source[], assignedTo[], from, to } | null,
 *              leadIds: [], segmentIds: [], importIds: [] }   (a union; deduplicated by phone)
 * Exclusion reasons: see EXCLUSION_REASONS in campaign.model.js.
 *
 * Rules every provider keeps: only the actor's visible leads (lead scope), only the campaign's
 * brand, opted-out / blocked people never eligible, marketing needs marketing consent.
 *
 * The mock below stands in until the Audience module is merged. It reads CRM leads through the
 * lead scope, parses CSV uploads in memory (gone after 2 hours or a restart), treats "has written
 * to this brand's WhatsApp number" or a consent column the uploader confirmed as consent, and keeps
 * opt-out signals in memory only. It stores nothing.
 */
import { randomUUID } from 'node:crypto';
import { LEAD_SOURCES, LEAD_STATUSES } from '#constants/leads.js';
import { leadScopeFilter } from '#modules/lead/lead.access.js';
import { Lead } from '#modules/lead/lead.model.js';
import { phoneHashFor } from '#utils/contact.js';
import { decryptField } from '#utils/field-encryption.js';
import { normalizePhone } from '#utils/phone.js';
import { escapeRegex } from '#utils/string.js';
import { WhatsAppConversation } from '../../whatsapp.model.js';

const IMPORT_TTL_MS = 2 * 60 * 60 * 1000;
const MAX_IMPORT_ROWS = 50_000;
const MAX_IMPORT_BYTES = 5 * 1024 * 1024;
const MAX_COLUMNS = 30;

// ---- CSV (the mock's only import format; Excel arrives with the Audience module) ----

/** RFC 4180 CSV: quoted fields, doubled quotes, CRLF or LF. Returns rows of strings. */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const input = String(text).replace(/^\uFEFF/, '');
  for (let i = 0; i < input.length; i += 1) {
    const char = input[i];
    if (quoted) {
      if (char === '"' && input[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"' && field === '') quoted = true;
    else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && input[i + 1] === '\n') i += 1;
      row.push(field);
      if (row.some((cell) => cell.trim() !== '')) rows.push(row);
      row = [];
      field = '';
    } else field += char;
  }
  row.push(field);
  if (row.some((cell) => cell.trim() !== '')) rows.push(row);
  return rows;
}

const YES = new Set(['yes', 'y', 'true', '1', 'opted in', 'opted_in', 'opt-in', 'optin', 'agreed']);
const columnName = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .slice(0, 100);

// ---- Mock state (memory only) ----

const imports = new Map(); // importId -> { owner, brand, rows, columns, expiresAt, … }
const suppressed = new Map(); // `${brand}:${phoneHash}` -> reason
const signals = [];

function liveImport(importId, actor, brand) {
  const item = imports.get(importId);
  if (!item || item.expiresAt < Date.now()) {
    imports.delete(importId);
    return null;
  }
  return item.owner === String(actor.id) && item.brand === brand ? item : null;
}

/** Leads that have written to this brand's WhatsApp number: the mock's idea of consent. */
async function chattedHashes(brand, hashes) {
  if (hashes.length === 0) return new Set();
  const chats = await WhatsAppConversation.find({
    brand,
    phoneHash: { $in: hashes },
    lastInboundAt: { $ne: null },
  })
    .select('phoneHash')
    .lean();
  return new Set(chats.map((chat) => chat.phoneHash));
}

const MOCK_SEGMENTS = [
  {
    id: 'mock-chatted',
    name: 'Wrote to us on WhatsApp',
    description: 'Leads of this brand who have messaged its WhatsApp number',
    leadFilters: { source: [LEAD_SOURCES.WHATSAPP] },
  },
  {
    id: 'mock-follow-up',
    name: 'Follow-ups and future buyers',
    description: 'Open leads marked Follow up or Future',
    leadFilters: { status: [LEAD_STATUSES.FOLLOW_UP, LEAD_STATUSES.FUTURE] },
  },
];

function leadQuery(actor, brand, filters = {}) {
  const and = [leadScopeFilter(actor), { brand }];
  if (filters.city) and.push({ city: new RegExp(`^${escapeRegex(filters.city.trim())}$`, 'i') });
  if (filters.status?.length) and.push({ status: { $in: filters.status } });
  if (filters.source?.length) and.push({ source: { $in: filters.source } });
  if (filters.assignedTo?.length) and.push({ assignedTo: { $in: filters.assignedTo } });
  if (filters.from || filters.to) {
    and.push({
      receivedAt: {
        ...(filters.from && { $gte: new Date(filters.from) }),
        ...(filters.to && { $lte: new Date(filters.to) }),
      },
    });
  }
  return { $and: and };
}

const LEAD_FIELDS = 'name phoneEnc phoneHash city interest assignedTo';

function leadRecipient(lead, origin) {
  const name = lead.name ?? '';
  return {
    phone: decryptField(lead.phoneEnc),
    phoneHash: lead.phoneHash,
    lead: String(lead._id),
    contactRef: null,
    origin,
    consent: null,
    attributes: {
      name,
      firstName: name.split(' ')[0] ?? '',
      city: lead.city ?? '',
      product: lead.interest ?? '',
      executive: lead.assignedTo?.name ?? '',
    },
    columns: {},
  };
}

export const mockAudienceProvider = {
  id: 'mock',
  mock: true,

  capabilities() {
    return {
      sources: ['leads', 'lead_ids', 'segments', 'imports'],
      // The CRM's leads have no state field: the Audience module adds it.
      leadFilters: ['city', 'status', 'source', 'assignedTo', 'from', 'to'],
      imports: { formats: ['csv'], maxRows: MAX_IMPORT_ROWS, maxBytes: MAX_IMPORT_BYTES },
    };
  },

  async listSegments() {
    return MOCK_SEGMENTS.map(({ id, name, description }) => ({ id, name, description }));
  },

  async searchLeads(actor, { brand, q = '', limit = 20 }) {
    const filter = leadQuery(actor, brand);
    const text = q.trim();
    if (text) filter.$and.push({ name: new RegExp(escapeRegex(text), 'i') });
    const leads = await Lead.find(filter)
      .select('name phoneMasked city status')
      .sort({ receivedAt: -1 })
      .limit(limit)
      .lean();
    return leads.map((lead) => ({
      id: String(lead._id),
      name: lead.name,
      phoneMasked: lead.phoneMasked,
      city: lead.city ?? '',
      status: lead.status,
    }));
  },

  async importFile(actor, { brand, filename, mimeType, buffer, consentConfirmed }) {
    const isCsv = /\.csv$/i.test(filename ?? '') || /csv|text\/plain/.test(mimeType ?? '');
    if (!isCsv) {
      const error = new Error(
        'Excel files are read by the Audience module, which is not connected yet. Save the sheet as CSV and upload that.',
      );
      error.code = 'AUDIENCE_FORMAT';
      throw error;
    }
    if (buffer.length > MAX_IMPORT_BYTES) {
      const error = new Error('The file is larger than 5 MB.');
      error.code = 'AUDIENCE_FILE_SIZE';
      throw error;
    }
    const table = parseCsv(buffer.toString('utf8'));
    if (table.length < 2) {
      const error = new Error('The file needs a header row and at least one row of people.');
      error.code = 'AUDIENCE_EMPTY';
      throw error;
    }
    const header = table[0].slice(0, MAX_COLUMNS).map(columnName);
    const phoneAt = header.findIndex((h) => /phone|mobile|whatsapp|number|contact/i.test(h));
    if (phoneAt < 0) {
      const error = new Error('No phone column found. Name one column "Phone" or "Mobile".');
      error.code = 'AUDIENCE_NO_PHONE';
      throw error;
    }
    const nameAt = header.findIndex((h, i) => i !== phoneAt && /name/i.test(h));
    const consentAt = header.findIndex((h) => /consent|opt.?in|agreed/i.test(h));
    const rows = [];
    const seen = new Set();
    const problems = [];
    let invalid = 0;
    let duplicates = 0;
    for (const [index, cells] of table.slice(1, MAX_IMPORT_ROWS + 1).entries()) {
      const phone = normalizePhone(cells[phoneAt]);
      if (!phone) {
        invalid += 1;
        if (problems.length < 20) problems.push({ row: index + 2, reason: 'invalid_phone' });
        continue;
      }
      const phoneHash = phoneHashFor(phone);
      if (seen.has(phoneHash)) {
        duplicates += 1;
        continue;
      }
      seen.add(phoneHash);
      const columns = {};
      header.forEach((name, i) => {
        if (i !== phoneAt && name)
          columns[name] = String(cells[i] ?? '')
            .trim()
            .slice(0, 500);
      });
      rows.push({
        phone,
        phoneHash,
        name:
          nameAt >= 0
            ? String(cells[nameAt] ?? '')
                .trim()
                .slice(0, 100)
            : '',
        consent:
          consentAt >= 0 &&
          YES.has(
            String(cells[consentAt] ?? '')
              .trim()
              .toLowerCase(),
          ),
        columns,
      });
    }
    const importId = randomUUID();
    const expiresAt = Date.now() + IMPORT_TTL_MS;
    imports.set(importId, {
      owner: String(actor.id),
      brand,
      filename: String(filename ?? 'upload.csv').slice(0, 200),
      rows,
      columns: header.filter((name, i) => name && i !== phoneAt),
      consentConfirmed: Boolean(consentConfirmed),
      expiresAt,
    });
    return {
      importId,
      filename: String(filename ?? 'upload.csv').slice(0, 200),
      rows: table.length - 1,
      valid: rows.length,
      invalid,
      duplicates,
      columns: header.filter((name, i) => name && i !== phoneAt),
      consentColumn: consentAt >= 0 ? header[consentAt] : null,
      expiresAt: new Date(expiresAt),
      problems,
    };
  },

  async resolve(actor, { brand, purpose, selection = {}, limit = Infinity }) {
    const excluded = {};
    const exclude = (reason, count = 1) => {
      if (count > 0) excluded[reason] = (excluded[reason] ?? 0) + count;
    };
    const byHash = new Map();
    let total = 0;
    const add = (recipient) => {
      total += 1;
      if (byHash.has(recipient.phoneHash)) return exclude('duplicate');
      byHash.set(recipient.phoneHash, recipient);
    };

    const filterSets = [];
    if (selection.leadFilters) filterSets.push({ filters: selection.leadFilters, origin: 'lead' });
    for (const id of selection.segmentIds ?? []) {
      const segment = MOCK_SEGMENTS.find((item) => item.id === id);
      if (segment) filterSets.push({ filters: segment.leadFilters, origin: 'segment' });
    }
    for (const { filters, origin } of filterSets) {
      const leads = await Lead.find(leadQuery(actor, brand, filters))
        .select(LEAD_FIELDS)
        .populate({ path: 'assignedTo', select: 'name' })
        .lean();
      for (const lead of leads) add(leadRecipient(lead, origin));
    }
    if (selection.leadIds?.length) {
      const leads = await Lead.find({
        $and: [leadQuery(actor, brand), { _id: { $in: selection.leadIds } }],
      })
        .select(LEAD_FIELDS)
        .populate({ path: 'assignedTo', select: 'name' })
        .lean();
      // Chosen ids that aren't this brand's visible leads are simply not there.
      exclude('not_visible', selection.leadIds.length - leads.length);
      for (const lead of leads) add(leadRecipient(lead, 'lead'));
    }
    const columns = new Set();
    for (const importId of selection.importIds ?? []) {
      const item = liveImport(importId, actor, brand);
      if (!item) {
        exclude('import_expired');
        continue;
      }
      item.columns.forEach((column) => columns.add(column));
      // An imported number that is one of the uploader's visible leads gets the lead's details.
      const leads = await Lead.find({
        $and: [leadQuery(actor, brand), { phoneHash: { $in: item.rows.map((row) => row.phoneHash) } }],
      })
        .select(LEAD_FIELDS)
        .populate({ path: 'assignedTo', select: 'name' })
        .lean();
      const leadOf = new Map(leads.map((lead) => [lead.phoneHash, lead]));
      for (const row of item.rows) {
        const lead = leadOf.get(row.phoneHash);
        const base = lead ? leadRecipient(lead, 'import') : null;
        add({
          phone: row.phone,
          phoneHash: row.phoneHash,
          lead: base?.lead ?? null,
          contactRef: null,
          origin: 'import',
          consent: row.consent && item.consentConfirmed ? 'import_declared' : null,
          attributes: base?.attributes ?? {
            name: row.name,
            firstName: row.name.split(' ')[0] ?? '',
            city: row.columns.City ?? row.columns.city ?? '',
            product: '',
            executive: '',
          },
          columns: row.columns,
        });
      }
    }

    const candidates = [...byHash.values()];
    const chatted = await chattedHashes(
      brand,
      candidates.filter((r) => !r.consent).map((r) => r.phoneHash),
    );
    const recipients = [];
    for (const recipient of candidates) {
      const block = suppressed.get(`${brand}:${recipient.phoneHash}`);
      if (block === 'opted_out' || block === 'blocked') {
        exclude(block);
        continue;
      }
      if (block === 'marketing_stopped' && purpose === 'marketing') {
        exclude('marketing_stopped');
        continue;
      }
      const consent = recipient.consent ?? (chatted.has(recipient.phoneHash) ? 'whatsapp_chat' : null);
      if (!consent) {
        exclude('no_consent');
        continue;
      }
      if (recipients.length >= limit) {
        exclude('over_limit');
        continue;
      }
      recipients.push({ ...recipient, consent });
    }
    return { total, recipients, excluded, columns: [...columns] };
  },

  async checkEligibility({ brand, purpose, recipients }) {
    const result = new Map();
    const chatted = await chattedHashes(
      brand,
      recipients.filter((r) => r.consent === 'whatsapp_chat').map((r) => r.phoneHash),
    );
    for (const recipient of recipients) {
      const block = suppressed.get(`${brand}:${recipient.phoneHash}`);
      let reason = null;
      if (block === 'opted_out' || block === 'blocked') reason = block;
      else if (block === 'marketing_stopped' && purpose === 'marketing') reason = 'marketing_stopped';
      else if (!recipient.consent) reason = 'no_consent';
      else if (recipient.consent === 'whatsapp_chat' && !chatted.has(recipient.phoneHash))
        reason = 'no_consent';
      result.set(recipient.phoneHash, { eligible: !reason, reason });
    }
    return result;
  },

  async recordSignal({ brand, phoneHash, signal, source, at = new Date() }) {
    if (signals.length >= 1000) signals.shift();
    signals.push({ brand, phoneHash, signal, source, at });
    if (signal === 'marketing_stopped') suppressed.set(`${brand}:${phoneHash}`, 'marketing_stopped');
  },
};

/** For tests and the local sandbox: the mock's in-memory records. */
export const mockAudience = Object.freeze({
  suppress(brand, phone, reason = 'opted_out') {
    suppressed.set(`${brand}:${phoneHashFor(normalizePhone(phone) ?? phone)}`, reason);
  },
  allow(brand, phone) {
    suppressed.delete(`${brand}:${phoneHashFor(normalizePhone(phone) ?? phone)}`);
  },
  signals: () => [...signals],
  reset() {
    imports.clear();
    suppressed.clear();
    signals.length = 0;
  },
});

let provider = mockAudienceProvider;

/** Integration point: the Audience module registers its provider here (null puts the mock back). */
export function setAudienceProvider(next) {
  provider = next ?? mockAudienceProvider;
}

export const audienceProvider = () => provider;
