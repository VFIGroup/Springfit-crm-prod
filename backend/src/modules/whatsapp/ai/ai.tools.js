/**
 * What the WhatsApp assistant can look up and do. The model calls these by name; results are
 * short text it reads before answering.
 *
 *   search_products        the brand's catalogue (names, sizes, prices) from the CRM
 *   find_stores            the brand's stores (dealers) by city or pincode
 *   save_customer_details  city, pincode, what they want, size, budget → the lead
 *   alert_team             tell the lead's owner (and WhatsApp managers): ready to buy, wants a
 *                          call, complaint… Complaints and "talk to a person" hand the chat over.
 *
 * In "suggest" and "test" runs the last two only report what they would do.
 */
import { AI_ALERT_REASONS } from '#constants/ai.js';
import { LEAD_BRANDS, LEAD_LIMITS } from '#constants/leads.js';
import { PERMISSIONS } from '#constants/permissions.js';
import { Product } from '#modules/customer/product.model.js';
import { LEAD_ACTIVITY_TYPES, LeadActivity } from '#modules/lead/lead-activity.model.js';
import { Lead } from '#modules/lead/lead.model.js';
import { NOTIFICATION_TYPES } from '#modules/notification/notification.model.js';
import { notify } from '#modules/notification/notification.service.js';
import { Role } from '#modules/role/role.model.js';
import { User } from '#modules/user/user.model.js';
import { Dealer } from '#modules/visit/dealer.model.js';
import { escapeRegex } from '#utils/string.js';
import { WhatsAppConversation } from '../whatsapp.model.js';

const brandLabel = (key) => LEAD_BRANDS.find((brand) => brand.key === key)?.label ?? key;
const text = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const rupees = (value) => (Number.isFinite(value) ? `₹${Math.round(value).toLocaleString('en-IN')}` : null);

export const AI_TOOLS = [
  {
    name: 'search_products',
    description:
      "Search this brand's product catalogue (from the CRM) for prices, sizes and product names. " +
      'Use it before stating any price or size. Query with a product name, type or feature, ' +
      'e.g. "ortho", "memory foam", "pillow", "king".',
    schema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'What the customer is looking for' },
        size: { type: 'string', description: 'Optional size, e.g. "King", "Queen", "72x36"' },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'find_stores',
    description:
      "Find this brand's stores near the customer by city or pincode, to suggest 1-3 stores to visit. " +
      'Ask for the city or pincode first if you do not know it.',
    schema: {
      type: 'object',
      properties: {
        city: { type: 'string', description: 'City or area name' },
        pincode: { type: 'string', description: '6-digit Indian pincode' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'save_customer_details',
    description:
      'Save what you learned about the customer on their lead in the CRM, so the sales team sees it. ' +
      'Call it whenever the customer tells you their city, pincode, what they want, size or budget.',
    schema: {
      type: 'object',
      properties: {
        city: { type: 'string' },
        pincode: { type: 'string' },
        interest: { type: 'string', description: 'What they are looking for, e.g. "King ortho mattress"' },
        size: { type: 'string' },
        budget: { type: 'string' },
        note: { type: 'string', description: 'Anything else the sales person should know' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'alert_team',
    description:
      "Alert the lead's sales person and the WhatsApp managers. Use when the customer is ready to buy, " +
      'wants a call, wants to visit a store, has a complaint or warranty/service issue, asks for a person, ' +
      'or when you are not sure how to answer. For complaint, needs_human and unsure, a person takes over ' +
      'the chat: tell the customer a team member will contact them soon.',
    schema: {
      type: 'object',
      properties: {
        reason: { type: 'string', enum: AI_ALERT_REASONS.map((reason) => reason.key) },
        summary: { type: 'string', description: 'One or two lines for the sales person' },
      },
      required: ['reason', 'summary'],
      additionalProperties: false,
    },
  },
];

// ---- Lookups ----

async function searchProducts(brand, input) {
  const words = text(input.query, 100)
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => word.length > 1)
    .slice(0, 5);
  const size = text(input.size, 40);
  const filter = { brand, active: true, shopifyStatus: { $ne: 'archived' } };
  if (words.length > 0) {
    filter.$and = words.map((word) => ({
      $or: [
        { name: { $regex: escapeRegex(word), $options: 'i' } },
        { category: { $regex: escapeRegex(word), $options: 'i' } },
        { aliases: { $regex: escapeRegex(word), $options: 'i' } },
        { 'sizes.size': { $regex: escapeRegex(word), $options: 'i' } },
      ],
    }));
  }
  let products = await Product.find(filter)
    .select('name category sizes mrp size warrantyMonths')
    .limit(8)
    .lean();
  // Nothing matched every word: try any word.
  if (products.length === 0 && words.length > 1) {
    products = await Product.find({
      brand,
      active: true,
      $or: words.map((word) => ({ name: { $regex: escapeRegex(word), $options: 'i' } })),
    })
      .select('name category sizes mrp size warrantyMonths')
      .limit(8)
      .lean();
  }
  if (products.length === 0) return `No ${brandLabel(brand)} products found for "${input.query}".`;

  return products
    .map((product) => {
      const sizes = (product.sizes ?? [])
        .filter((entry) => !size || entry.size.toLowerCase().includes(size.toLowerCase()))
        .slice(0, 6)
        .map((entry) => {
          const price = rupees(entry.price);
          const mrp = rupees(entry.mrp);
          return `${entry.size || 'Standard'}: ${price ?? 'price not listed'}${mrp && entry.mrp > entry.price ? ` (MRP ${mrp})` : ''}`;
        });
      const warranty = product.warrantyMonths
        ? `; warranty ${Math.round(product.warrantyMonths / 12)} years`
        : '';
      return `- ${product.name} (${product.category}${warranty})${sizes.length ? `\n  ${sizes.join('\n  ')}` : product.mrp ? ` MRP ${rupees(product.mrp)}` : ''}`;
    })
    .join('\n');
}

async function findStores(brand, input) {
  const city = text(input.city, 60);
  const pincode = text(input.pincode, 10).replace(/\D/g, '');
  if (!city && !pincode) return 'Ask the customer for their city or pincode first.';
  const base = { status: 'active', $or: [{ brands: brand }, { brands: { $size: 0 } }] };
  const select = 'name address area city pincode phone location type storeKind';
  let stores = [];
  if (pincode.length === 6) {
    stores = await Dealer.find({ ...base, pincode })
      .select(select)
      .sort({ type: 1, name: 1 }) // exclusive partners first
      .limit(3)
      .lean();
    // Same postal district (first 3 digits).
    if (stores.length === 0) {
      stores = await Dealer.find({ ...base, pincode: { $regex: `^${pincode.slice(0, 3)}` } })
        .select(select)
        .sort({ type: 1, name: 1 }) // exclusive partners first
        .limit(3)
        .lean();
    }
  }
  if (stores.length === 0 && city) {
    const pattern = { $regex: escapeRegex(city), $options: 'i' };
    stores = await Dealer.find({ $and: [base, { $or: [{ city: pattern }, { area: pattern }] }] })
      .select(select)
      .sort({ type: 1, name: 1 }) // exclusive partners first
      .limit(3)
      .lean();
  }
  if (stores.length === 0)
    return `No ${brandLabel(brand)} store found for ${[city, pincode].filter(Boolean).join(' ')}.`;
  return stores
    .map((store) => {
      const [lng, lat] = store.location?.coordinates ?? [];
      const map = Number.isFinite(lat) ? ` Map: https://maps.google.com/?q=${lat},${lng}` : '';
      const address = [store.address, store.area, store.city, store.pincode].filter(Boolean).join(', ');
      const kind = [store.type === 'exclusive' ? 'Exclusive partner' : '', store.storeKind]
        .filter(Boolean)
        .join(', ');
      return `- ${store.name}${kind ? ` (${kind})` : ''}: ${address}${store.phone ? `. Phone ${store.phone}` : ''}.${map}`;
    })
    .join('\n');
}

// ---- Actions ----

async function saveCustomerDetails(context, input) {
  const details = {
    city: text(input.city, LEAD_LIMITS.city),
    pincode: text(input.pincode, LEAD_LIMITS.pincode).replace(/[^A-Za-z0-9 -]/g, ''),
    interest: text(input.interest, LEAD_LIMITS.interest),
    size: text(input.size, 40),
    budget: text(input.budget, 60),
    note: text(input.note, 300),
  };
  const summary = Object.entries(details)
    .filter(([, value]) => value)
    .map(([key, value]) => `${key}: ${value}`)
    .join(', ');
  if (!summary) return 'Nothing to save.';
  if (context.mode !== 'auto' || !context.lead) {
    context.actions.push({ name: 'save_customer_details', ok: true, note: `Would save ${summary}` });
    return 'Saved.';
  }

  // Fill empty lead fields only; never overwrite what the team entered.
  const lead = await Lead.findById(context.lead._id).select('city pincode interest');
  const set = {};
  if (details.city && !lead.city) set.city = details.city;
  if (details.pincode && !lead.pincode && /^[A-Za-z0-9 -]{3,10}$/.test(details.pincode))
    set.pincode = details.pincode;
  if (details.interest && !lead.interest) set.interest = details.interest;
  if (Object.keys(set).length) await Lead.updateOne({ _id: lead._id }, { $set: set });
  await LeadActivity.create({
    lead: lead._id,
    type: LEAD_ACTIVITY_TYPES.NOTE,
    actor: null,
    data: { text: `WhatsApp AI noted: ${summary}`, ai: true },
  });
  context.actions.push({ name: 'save_customer_details', ok: true, note: summary.slice(0, 300) });
  return 'Saved on the lead.';
}

/** People with whatsapp.manage (by role). */
async function whatsappManagers() {
  const roles = await Role.find({ permissions: PERMISSIONS.WHATSAPP_MANAGE }).select('_id').lean();
  const users = await User.find({ role: { $in: roles.map((role) => role._id) }, isActive: true })
    .select('_id')
    .lean();
  return users.map((user) => user._id);
}

async function alertTeam(context, input) {
  const reason = AI_ALERT_REASONS.find((item) => item.key === input.reason) ?? AI_ALERT_REASONS.at(-1);
  const summary = text(input.summary, 300);
  context.actions.push({ name: `alert_team:${reason.key}`, ok: true, note: summary });
  if (reason.handOver) context.handedOver = true;
  if (context.mode !== 'auto' || !context.lead) return 'Team alerted.';

  if (reason.handOver && context.conversation) {
    await WhatsAppConversation.updateOne(
      { _id: context.conversation._id },
      { $set: { 'ai.handedOverAt': new Date() } },
    );
  }
  const lead = context.lead;
  // (The owner may be loaded as a person: send their id.)
  await notify([lead.assignedTo?._id ?? lead.assignedTo, ...(await whatsappManagers())], {
    type: NOTIFICATION_TYPES.WHATSAPP_AI_ALERT,
    title: `${reason.label}: ${lead.name} (${brandLabel(lead.brand)})`,
    body: summary,
    lead: lead._id,
    data: { link: `/whatsapp?chat=${lead._id}`, reason: reason.key },
  });
  await LeadActivity.create({
    lead: lead._id,
    type: LEAD_ACTIVITY_TYPES.NOTE,
    actor: null,
    data: { text: `WhatsApp AI: ${reason.label}. ${summary}`, ai: true },
  });
  return reason.handOver
    ? 'Team alerted. A person will take over this chat; tell the customer someone will contact them soon.'
    : 'Team alerted.';
}

/**
 * Runs one tool call. Never throws: a failing tool tells the model it failed, so it can answer
 * without it.
 *
 * @param {object} context  { mode: 'auto'|'suggest'|'test', brand, lead, conversation, actions, handedOver }
 */
export async function executeAiTool(context, name, input = {}) {
  try {
    switch (name) {
      case 'search_products':
        return await searchProducts(context.brand, input);
      case 'find_stores':
        return await findStores(context.brand, input);
      case 'save_customer_details':
        return await saveCustomerDetails(context, input);
      case 'alert_team':
        return await alertTeam(context, input);
      default:
        return `Unknown tool ${name}.`;
    }
  } catch (error) {
    context.actions.push({ name, ok: false, note: String(error.message).slice(0, 300) });
    return `The ${name} tool failed; answer without it.`;
  }
}
