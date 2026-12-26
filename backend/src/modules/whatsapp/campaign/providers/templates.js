/**
 * Templates for campaigns: the WhatsApp → Templates library (template-library.js), read only
 * (docs/whatsapp-campaigns.md → "Templates"). A campaign can only use a template that
 *   - belongs to its brand AND to the account that brand sends templates from (never an old or
 *     another brand's account),
 *   - WhatsApp approved, in the campaign's category (marketing or utility),
 *   - the CRM can send (template-compat.js: no carousels, locations, flows…).
 *
 * CampaignTemplate: { id, metaId, brand, accountId, name, language, category, status, quality,
 *   parameterFormat, components, header, body, footer, buttons, variables: [{ part, key, kind, label,
 *   example }], supported, problems, suggestedMappings }
 */
import mongoose from 'mongoose';
import { LEAD_BRANDS } from '#constants/leads.js';
import { logger } from '#config/logger.js';
import { analyzeTemplate } from '../../template-compat.js';
import { guessSource } from '../../template-fields.js';
import { refreshBrandTemplates } from '../../template-library.js';
import { WhatsAppTemplate, WhatsAppTemplateSync } from '../../template.model.js';
import { templateSourceForBrand } from '../../whatsapp.service.js';
import { variableOfSlot } from '../campaign.variables.js';

const brandLabel = (key) => LEAD_BRANDS.find((brand) => brand.key === key)?.label ?? key;

/** The account this brand sends templates from, or null (none set, or sending switched off). */
async function accountOf(brand) {
  const source = await templateSourceForBrand(brand).catch(() => null);
  return source?.accountId ? String(source.accountId) : null;
}

// The template's own CRM mapping (Templates page) -> what a campaign can fill a blank with.
const FROM_LIBRARY = {
  'lead.name': 'customer_name',
  'lead.first_name': 'first_name',
  'lead.city': 'city',
  'lead.interest': 'product',
  'staff.name': 'executive',
};

/** The mappings to start from: what the Templates page says, else a guess from the sample. */
function suggestMappings(row, analysis) {
  const mappings = [];
  for (const slot of analysis.slots) {
    const field =
      row.variableMap?.[slot.slot] || (slot.kind === 'text' ? guessSource(slot, row.brand) : null);
    const { part, key } = variableOfSlot(slot);
    if (field === 'brand.name') mappings.push({ part, key, source: 'static', value: brandLabel(row.brand) });
    else if (FROM_LIBRARY[field]) mappings.push({ part, key, source: FROM_LIBRARY[field] });
  }
  return mappings;
}

function toCampaignTemplate(row) {
  const analysis = analyzeTemplate(row);
  return {
    id: String(row._id),
    metaId: row.metaId,
    brand: row.brand,
    accountId: row.accountId,
    name: row.name,
    language: row.language,
    category: row.category,
    status: row.status,
    quality: row.quality,
    parameterFormat: row.parameterFormat ?? null,
    components: row.components ?? [],
    header: analysis.header ? { format: analysis.header.format, text: analysis.header.text } : null,
    body: analysis.body,
    footer: analysis.footer,
    buttons: analysis.buttons.map(({ type, text, url, phone, dynamic }) => ({
      type,
      text,
      url,
      phone,
      dynamic,
    })),
    variables: analysis.slots.map((slot) => ({
      ...variableOfSlot(slot),
      kind: slot.kind,
      label: slot.label,
      example: slot.example ?? null,
    })),
    supported: analysis.sendable,
    problems: analysis.problems.map((problem) => problem.message),
    suggestedMappings: suggestMappings(row, analysis),
  };
}

export const templateProvider = Object.freeze({
  id: 'library',

  /** Approved marketing and utility templates of the brand's own account. */
  async listApproved(brand) {
    const accountId = await accountOf(brand);
    if (!accountId) return [];
    // Never read yet (a new brand or server): read once now, as the chat's template list does.
    if (!(await WhatsAppTemplateSync.exists({ brand, accountId }))) {
      await refreshBrandTemplates(brand).catch((error) =>
        logger.warn({ err: error, brand }, 'Templates not read for the campaign list'),
      );
    }
    const rows = await WhatsAppTemplate.find({
      brand,
      accountId,
      status: 'APPROVED',
      category: { $in: ['MARKETING', 'UTILITY'] },
    })
      .sort({ name: 1, language: 1 })
      .limit(1000)
      .lean();
    return rows.map(toCampaignTemplate);
  },

  /** The template as it is now (any status), or null: gone, or not this brand's own. */
  async getTemplate(brand, id) {
    if (!mongoose.isValidObjectId(id)) return null;
    const accountId = await accountOf(brand);
    if (!accountId) return null;
    const row = await WhatsAppTemplate.findOne({ _id: id, brand, accountId }).lean();
    return row ? toCampaignTemplate(row) : null;
  },
});

/**
 * What the customer sees of a template, as one string: when it differs from the approved
 * campaign's copy, the template was edited at WhatsApp since. (Meta's sample links are left out:
 * they change on every read.)
 */
export const contentOf = (template) =>
  JSON.stringify([
    template?.header?.format ?? null,
    template?.header?.text ?? null,
    template?.body ?? '',
    template?.footer ?? null,
    (template?.buttons ?? []).map((button) => [
      button.type,
      button.text ?? null,
      button.url ?? null,
      button.phone ?? null,
    ]),
  ]);
