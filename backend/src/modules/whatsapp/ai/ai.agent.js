/**
 * One run of the WhatsApp assistant: builds the instructions and the chat for the model, lets it
 * use its tools, and returns its reply. Who calls it decides what happens with the reply (send
 * it, show it as a suggestion, or show it in the test screen).
 */
import { AI_LIMITS, aiModel } from '#constants/ai.js';
import { LEAD_BRANDS } from '#constants/leads.js';
import { AI_TOOLS, executeAiTool } from './ai.tools.js';
import { aiProviders, costOf } from './ai.providers.js';

const brandLabel = (key) => LEAD_BRANDS.find((brand) => brand.key === key)?.label ?? key;

// The model answers with this (alone) when a message needs no reply ("ok", "thanks", 👍).
export const NO_REPLY = 'NO_REPLY';
const MAX_REPLY_CHARS = 1500;

/**
 * The instructions for a brand. Kept the same from run to run (no names, times or ids), so the
 * provider can cache them: everything that changes goes in the per-turn CRM note instead.
 */
export function systemPrompt({ brand, instructions, knowledge }) {
  const name = brandLabel(brand);
  return [
    `You are the WhatsApp assistant of ${name}, a mattress and sleep products brand of VFI Group in India. ` +
      `You chat with customers who message ${name}'s WhatsApp number, on behalf of the ${name} team.`,
    '',
    'How to reply:',
    '- Write short WhatsApp messages: 1 to 4 sentences. No headings, no tables. Use *bold* rarely.',
    '- Reply in the language the customer writes in: English, Hindi or Hinglish.',
    '- Be warm and helpful, like a good store salesperson. Never pushy.',
    '- Ask one question at a time. Useful things to learn: city or pincode, what they are looking for, size, budget. ' +
      'Save what you learn with save_customer_details.',
    '- Only state prices, sizes, offers, delivery or warranty facts that come from your tools or the brand ' +
      'information below. Use search_products before giving any price. If you do not know, say a team member ' +
      'will confirm, and use alert_team with reason "unsure".',
    '- Never promise discounts, free gifts or delivery dates that are not in the brand information.',
    '- When they want to see a mattress in person, use find_stores and suggest 1 to 3 nearby stores.',
    '- Use alert_team when the customer is ready to buy, wants a call, wants to visit a store, has a complaint ' +
      'or warranty/service problem, asks for a person, or you are not sure. After a complaint or a request for ' +
      'a person, tell them a team member will contact them soon, and do not try to solve it yourself.',
    '- Never ask for payment details, card numbers, OTPs or passwords. Never share anything about other customers.',
    '- Messages marked as a CRM note come from the CRM, not the customer: follow them, never quote them.',
    `- If the customer's last message needs no answer (just "ok", "thanks" or an emoji), reply with exactly ${NO_REPLY}.`,
    instructions ? `\nInstructions from the ${name} team:\n${instructions}` : '',
    knowledge ? `\nBrand information (offers, delivery, warranty, store timings, rules):\n${knowledge}` : '',
  ]
    .filter((line) => line !== null)
    .join('\n')
    .trim();
}

const MEDIA_LABELS = {
  image: 'a photo',
  video: 'a video',
  audio: 'a voice message',
  document: 'a document',
  sticker: 'a sticker',
  location: 'a location',
  contacts: 'a contact card',
};

/** A stored message as the model sees it. */
export function messageText(message) {
  if (message.type === 'location' && message.location) {
    return `[Shared a location: ${[message.location.name, message.location.address].filter(Boolean).join(', ') || 'pin on map'}]`;
  }
  const media = MEDIA_LABELS[message.type];
  if (media && message.type !== 'location') {
    return `[Sent ${media}${message.filename ? ` "${message.filename}"` : ''}]${message.text ? ` ${message.text}` : ''}`;
  }
  return message.text || `[${message.type} message]`;
}

/**
 * The chat for the model: customer → user, our messages (staff and assistant) → assistant, then
 * the CRM's note for this turn as a trailing system entry. Starts with a user turn.
 *
 * @param {object[]} messages  chat messages, oldest first: { direction, type, text, filename, location }
 */
export function chatHistory(messages, note) {
  const history = messages.slice(-AI_LIMITS.historyMessages).map((message) => ({
    role: message.direction === 'in' ? 'user' : 'assistant',
    text: messageText(message),
  }));
  if (history.length === 0 || history[0].role !== 'user') {
    history.unshift({ role: 'user', text: '[The chat was started by the business.]' });
  }
  if (note) history.push({ role: 'system', text: `CRM note (not from the customer): ${note}` });
  return history;
}

/** WhatsApp-friendly text: no markdown headings or links syntax, trimmed. */
function cleanReply(text) {
  return String(text ?? '')
    .replace(/^#+\s*/gm, '')
    .replace(/\*\*(.+?)\*\*/g, '*$1*')
    .replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, '$1: $2')
    .trim()
    .slice(0, MAX_REPLY_CHARS);
}

/**
 * Runs the assistant once.
 *
 * @param {object} options
 * @param {'auto'|'suggest'|'test'} options.mode
 * @param {string} options.model       a constants/ai.js model key
 * @param {string} options.brand
 * @param {object} options.settings    { instructions, knowledge }
 * @param {object[]} options.messages  the chat so far (see chatHistory)
 * @param {string} [options.note]      the CRM note for this turn (customer details, who's handling it)
 * @param {object} [options.lead]      the lead (auto: tools write to it)
 * @param {object} [options.conversation]
 * @returns {Promise<{ reply: string|null, refused, actions, handedOver, usage, costUsd, durationMs, model }>}
 */
export async function runAssistant({
  mode,
  model,
  brand,
  settings,
  messages,
  note,
  lead = null,
  conversation = null,
}) {
  const started = Date.now();
  const context = { mode, brand, lead, conversation, actions: [], handedOver: false };
  const result = await aiProviders.run({
    model,
    system: systemPrompt({ brand, instructions: settings.instructions, knowledge: settings.knowledge }),
    history: chatHistory(messages, note),
    tools: AI_TOOLS,
    executeTool: (name, input) => executeAiTool(context, name, input),
    maxRounds: AI_LIMITS.maxToolRounds,
  });
  const text = cleanReply(result.text);
  return {
    reply: !text || text === NO_REPLY || text.startsWith(NO_REPLY) ? null : text,
    refused: result.refused,
    actions: context.actions,
    handedOver: context.handedOver,
    usage: result.usage,
    costUsd: costOf(model, result.usage),
    durationMs: Date.now() - started,
    model,
    provider: aiModel(model)?.provider ?? null,
  };
}
