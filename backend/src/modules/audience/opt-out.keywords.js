/**
 * Which WhatsApp messages mean "stop sending me marketing" (docs/whatsapp-audience.md, "STOP").
 *
 * Only a message that is nothing but the request counts, whatever its case, spaces or punctuation:
 * "STOP", "Stop!", "please stop", "Unsubscribe me". A sentence that happens to contain the word
 * ("Don't stop the delivery", "Where is your bus stop store?") never does; staff read those.
 * "Cancel", "end" and "quit" are left out on purpose: here they are usually about an order.
 */
const PHRASES = [
  'stop',
  'stop all',
  'stopall',
  'stop promotions',
  'stop promotion',
  'stop promo',
  'stop offers',
  'stop ads',
  'stop marketing',
  'stop marketing messages',
  'stop messages',
  'stop message',
  'stop messaging',
  'stop messaging me',
  'stop sending',
  'stop sending me messages',
  'stop sending messages',
  'stop it',
  'stop this',
  'please stop',
  'stop please',
  'pls stop',
  'plz stop',
  'please stop messages',
  'please stop sending messages',
  'please stop messaging me',
  'unsubscribe',
  'unsubscribe me',
  'please unsubscribe',
  'please unsubscribe me',
  'un subscribe',
  // Meta's own examples of a marketing template's opt-out quick-reply button.
  'unsubscribe from promos',
  'unsubscribe from promotions',
  'unsubscribe from all',
  'unsubscribe from offers',
  'stop all promotions',
  'opt out',
  'optout',
  'opt me out',
  'please opt me out',
  'do not message me',
  'dont message me',
  'do not send messages',
  'dont send messages',
  'do not send me messages',
  'dont send me messages',
  'no more messages',
  'no more promotions',
  'remove me',
  'remove my number',
  // Hindi, in both scripts.
  'स्टॉप',
  'स्टाप',
  'बंद करो',
  'बंद करें',
  'बंद कर दो',
  'बन्द करो',
  'बन्द करें',
  'मैसेज बंद करो',
  'मैसेज मत भेजो',
  'band karo',
  'band kro',
  'band kar do',
  'band karen',
  'message band karo',
  'message mat bhejo',
  'msg mat bhejo',
];

/** Lower case, no punctuation or emoji, single spaces. Keeps every script's letters and marks. */
const normalise = (text) =>
  String(text ?? '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim();

const KEYWORDS = new Set(PHRASES.map(normalise));
// Longer than any phrase: not worth normalising.
const MAX_LENGTH = 80;

/** True when the whole message is a request to stop. */
export function isOptOutText(text) {
  const value = String(text ?? '');
  if (!value || value.length > MAX_LENGTH) return false;
  return KEYWORDS.has(normalise(value));
}

/** The text a customer typed or tapped in a webhook message (never a caption), or null. */
export function replyTextOf(message) {
  if (message?.type === 'text') return message.text?.body ?? null;
  if (message?.type === 'button') return message.button?.text ?? null;
  if (message?.type === 'interactive') {
    const reply = message.interactive?.button_reply ?? message.interactive?.list_reply;
    return reply?.title ?? null;
  }
  return null;
}
