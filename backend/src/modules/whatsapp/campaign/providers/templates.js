/**
 * Templates for campaigns, through one interface (docs/whatsapp-campaigns.md → "Integration
 * contract: templates"). The Templates module (WhatsApp → Templates, branch
 * feature/whatsapp-templates) owns templates; campaigns only read approved ones.
 *
 * TemplateProvider:
 *   id                       'library' | 'fixtures' | 'none'
 *   mock                     true when the data is made up (live sending refuses it)
 *   listApproved(brand)      Promise<CampaignTemplate[]>  approved templates of that brand only
 *   getTemplate(brand, id)   Promise<CampaignTemplate|null>  current state (null: gone / other brand)
 *
 * CampaignTemplate (the WhatsAppTemplate document's shape, plus id/provider):
 *   { id, provider, brand, accountId, name, language, category, status, parameterFormat,
 *     header: { format: TEXT|IMAGE|VIDEO|DOCUMENT|LOCATION, text, example } | null,
 *     body, footer, buttons: [{ type, text, url, phone, dynamic }],
 *     variables: [{ part: 'header'|'body'|'button-<i>', key, example }] }
 *
 * Which provider: the library as soon as its model (WhatsAppTemplate) is registered, i.e. once
 * the Templates module is merged; until then made-up fixtures outside production, and nothing
 * in production. Tests can set one with setTemplateProvider().
 */
import mongoose from 'mongoose';
import { config } from '#config/env.js';
import { LEAD_BRAND_KEYS } from '#constants/leads.js';
import { profileFor } from '../../sending-profile.js';

const PLACEHOLDER = /\{\{\s*([\w]+)\s*\}\}/g;
const keysOf = (text) => [...new Set([...String(text ?? '').matchAll(PLACEHOLDER)].map((m) => m[1]))];

/** The variables of a template, in order: header, body, then each dynamic link button. */
export function variablesOf({ header, body, buttons = [] }) {
  const variables = [];
  if (header?.format === 'TEXT')
    for (const key of keysOf(header.text)) variables.push({ part: 'header', key });
  for (const key of keysOf(body)) variables.push({ part: 'body', key });
  buttons.forEach((button, index) => {
    if (button.type === 'URL' && button.dynamic) variables.push({ part: `button-${index}`, key: '1' });
  });
  return variables;
}

// ---- The Templates module's library (once merged) ----

function fromLibrary(doc) {
  return {
    id: String(doc._id),
    provider: 'library',
    brand: doc.brand,
    accountId: doc.accountId ?? null,
    name: doc.name,
    language: doc.language,
    category: doc.category ?? 'UTILITY',
    status: doc.status,
    parameterFormat: doc.parameterFormat ?? null,
    header: doc.header ? { format: doc.header.format, text: doc.header.text ?? null, example: null } : null,
    body: doc.body ?? '',
    footer: doc.footer ?? null,
    buttons: (doc.buttons ?? []).map((b) => ({
      type: b.type,
      text: b.text ?? null,
      url: b.url ?? null,
      phone: b.phone ?? null,
      dynamic: Boolean(b.dynamic),
    })),
    variables: (doc.variables ?? []).map((v) => ({ part: v.part, key: v.key, example: v.example ?? null })),
  };
}

const libraryModel = () => mongoose.models.WhatsAppTemplate ?? null;

export const libraryProvider = Object.freeze({
  id: 'library',
  mock: false,
  async listApproved(brand) {
    const docs = await libraryModel()
      .find({ brand, status: 'APPROVED', category: { $in: ['MARKETING', 'UTILITY'] } })
      .sort({ name: 1 })
      .limit(500)
      .lean();
    return docs.map(fromLibrary);
  },
  async getTemplate(brand, id) {
    if (!mongoose.isValidObjectId(id)) return null;
    const doc = await libraryModel().findOne({ _id: id, brand }).lean();
    return doc ? fromLibrary(doc) : null;
  },
});

// ---- Made-up templates (until the Templates module is merged; never in production) ----

const FIXTURE_SPECS = [
  {
    name: 'festive_offer',
    category: 'MARKETING',
    header: { format: 'IMAGE', text: null, example: 'https://demo.test/media/festive.jpg' },
    body: 'Hi {{1}}, our festive sale is on! Get up to 30% off on {{2}} at your nearest {BRAND} store. Offer valid till Sunday.',
    footer: 'Reply STOP to stop these messages',
    buttons: [
      { type: 'URL', text: 'See offers', url: 'https://demo.test/offers/{{1}}', dynamic: true },
      { type: 'QUICK_REPLY', text: 'Stop promotions' },
    ],
    examples: { 'body.1': 'Asha', 'body.2': 'mattresses', 'button-0.1': 'festive' },
  },
  {
    name: 'store_visit_reminder',
    category: 'UTILITY',
    header: { format: 'TEXT', text: 'Your {BRAND} store visit', example: null },
    body: 'Hello {{1}}, this is a reminder of your visit to our {{2}} store. {{3}} will be there to help you choose.',
    footer: null,
    buttons: [{ type: 'PHONE_NUMBER', text: 'Call the store', phone: '+911100000000' }],
    examples: { 'body.1': 'Asha', 'body.2': 'Gurugram', 'body.3': 'Rahul' },
  },
  {
    name: 'new_catalogue',
    category: 'MARKETING',
    header: { format: 'DOCUMENT', text: null, example: 'https://demo.test/media/catalogue.pdf' },
    body: 'Hi {{customer_name}}, here is the new {BRAND} catalogue with this season’s range.',
    footer: null,
    buttons: [],
    parameterFormat: 'NAMED',
    examples: { 'body.customer_name': 'Asha' },
  },
  {
    name: 'sleep_tips_video',
    category: 'MARKETING',
    header: { format: 'VIDEO', text: null, example: 'https://demo.test/media/sleep.mp4' },
    body: 'Hi {{1}}, watch how the right mattress changes your sleep. Questions? Just reply here.',
    footer: null,
    buttons: [{ type: 'QUICK_REPLY', text: 'Talk to an expert' }],
    examples: { 'body.1': 'Asha' },
  },
  {
    name: 'order_follow_up',
    category: 'UTILITY',
    header: null,
    body: 'Hi {{1}}, thank you for your interest in {{2}}. Reply to this message and we will help you right away.',
    footer: null,
    buttons: [],
    examples: { 'body.1': 'Asha', 'body.2': 'the Ortho mattress' },
  },
];

const brandLabel = (brand) => brand.charAt(0).toUpperCase() + brand.slice(1);

function fixturesFor(brand) {
  // "As if read from the brand's own template account", so launch checks see the right account.
  const accountId = profileFor(brand)?.templateAccountId ?? `fixture-${brand}`;
  return FIXTURE_SPECS.map((spec, index) => {
    const fill = (text) => (text ? text.replaceAll('{BRAND}', brandLabel(brand)) : text);
    const header = spec.header ? { ...spec.header, text: fill(spec.header.text) } : null;
    const buttons = spec.buttons.map((b) => ({
      type: b.type,
      text: b.text ?? null,
      url: b.url ?? null,
      phone: b.phone ?? null,
      dynamic: Boolean(b.dynamic),
    }));
    const body = fill(spec.body);
    return {
      id: `fx-${brand}-${index + 1}`,
      provider: 'fixtures',
      brand,
      accountId,
      name: `${brand}_${spec.name}`,
      language: 'en',
      category: spec.category,
      status: 'APPROVED',
      parameterFormat: spec.parameterFormat ?? 'POSITIONAL',
      header,
      body,
      footer: spec.footer,
      buttons,
      variables: variablesOf({ header, body, buttons }).map((v) => ({
        ...v,
        example: spec.examples[`${v.part}.${v.key}`] ?? null,
      })),
    };
  });
}

export const fixtureProvider = Object.freeze({
  id: 'fixtures',
  mock: true,
  async listApproved(brand) {
    return LEAD_BRAND_KEYS.includes(brand) ? fixturesFor(brand) : [];
  },
  async getTemplate(brand, id) {
    return (await this.listApproved(brand)).find((template) => template.id === id) ?? null;
  },
});

const noProvider = Object.freeze({
  id: 'none',
  mock: false,
  async listApproved() {
    return [];
  },
  async getTemplate() {
    return null;
  },
});

let override = null;

/** For tests and integration: use this provider instead of the automatic choice (null resets). */
export function setTemplateProvider(provider) {
  override = provider;
}

export function templateProvider() {
  if (override) return override;
  if (libraryModel()) return libraryProvider;
  return config.env === 'production' ? noProvider : fixtureProvider;
}
