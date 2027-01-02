/**
 * Is an exported message already in the CRM? Since the CRM joined each number it has received
 * copies of the same chats, so the last weeks of an export overlap with live messages. Exports
 * have no message ids: messages are compared by person, direction, time and text.
 *
 * Each live message answers for one row only, closest in time first. Two "ok"s a minute apart
 * against one live "ok" leave one of them to import.
 */
import { decryptField } from '#utils/field-encryption.js';
import { WhatsAppConversation, WhatsAppMessage } from '../whatsapp.model.js';
import { comparableText } from './history.text.js';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
// Exports can be to the minute, and each side notes the time at a slightly different moment.
const SAME_MS = 2 * MINUTE;
const APART_MS = 15 * MINUTE;
const NO_TEXT_MS = MINUTE;
const SIMILAR_FROM = 20; // characters
// India's offset: a file read in the wrong time zone is out by exactly this.
const ZONE_MS = 330 * MINUTE;

function liveText(message) {
  if (!message.contentEnc) return '';
  try {
    return comparableText(JSON.parse(decryptField(message.contentEnc))?.text);
  } catch {
    return '';
  }
}

/** Live messages of these people with this brand around the rows' times. Map(phoneHash -> [...]). */
async function liveMessages(brand, rows, margin) {
  const chats = await WhatsAppConversation.find({
    brand,
    phoneHash: { $in: [...new Set(rows.map((row) => row.phoneHash))] },
  })
    .select('phoneHash')
    .lean();
  if (chats.length === 0) return new Map();
  const times = rows.map((row) => row.at.getTime());
  const messages = await WhatsAppMessage.find({
    conversation: { $in: chats.map((chat) => chat._id) },
    at: { $gte: new Date(Math.min(...times) - margin), $lte: new Date(Math.max(...times) + margin) },
  })
    .select('conversation direction at contentEnc')
    .lean();
  const hashOf = new Map(chats.map((chat) => [String(chat._id), chat.phoneHash]));
  const byPerson = new Map();
  for (const message of messages) {
    const hash = hashOf.get(String(message.conversation));
    const list = byPerson.get(hash) ?? [];
    list.push({
      id: message._id,
      key: String(message._id),
      dir: message.direction,
      at: message.at.getTime(),
      text: liveText(message),
    });
    byPerson.set(hash, list);
  }
  return byPerson;
}

const similar = (a, b) =>
  a.length >= SIMILAR_FROM && b.length >= SIMILAR_FROM && (a.includes(b) || b.includes(a));

/** How sure a row and a live message are the same: 'same', a review reason, or null. */
function compare(row, live) {
  if (row.dir !== live.dir) return null;
  const apart = Math.abs(row.at.getTime() - live.at);
  if (row.text && row.text === live.text)
    return apart <= SAME_MS ? 'same' : apart <= APART_MS ? 'time_apart' : null;
  if (apart <= SAME_MS && similar(row.text, live.text)) return 'similar_text';
  if (apart <= NO_TEXT_MS && (!row.text || !live.text)) return 'no_text';
  return null;
}
const SURENESS = ['same', 'time_apart', 'similar_text', 'no_text'];

/**
 * Compares a set of rows ({ phoneHash, dir, at, text: comparable }) with the live chats.
 * `used`: live messages already matched in this run (updated). Returns a Map from the row to
 * { verdict, live }, for rows that are or may be in the CRM. `zone` counts rows whose text is in
 * the CRM at the same time, and exactly one time zone away.
 */
export async function matchLive(brand, rows, { used, zone = null }) {
  const found = new Map();
  if (rows.length === 0) return found;
  const byPerson = await liveMessages(brand, rows, zone ? ZONE_MS + SAME_MS : APART_MS);
  if (byPerson.size === 0) return found;
  const pairs = [];
  for (const row of rows) {
    for (const live of byPerson.get(row.phoneHash) ?? []) {
      const verdict = compare(row, live);
      if (verdict)
        pairs.push({
          row,
          live,
          rank: SURENESS.indexOf(verdict),
          apart: Math.abs(row.at.getTime() - live.at),
        });
      if (zone && row.dir === live.dir && row.text.length >= 4 && row.text === live.text) {
        const apart = Math.abs(row.at.getTime() - live.at);
        if (apart <= SAME_MS) zone.same += 1;
        else if (Math.abs(apart - ZONE_MS) <= SAME_MS) zone.shifted += 1;
      }
    }
  }
  pairs.sort((a, b) => a.rank - b.rank || a.apart - b.apart);
  for (const { row, live, rank } of pairs) {
    if (found.has(row) || used.has(live.key)) continue;
    used.add(live.key);
    found.set(row, { verdict: SURENESS[rank], live: live.id });
  }
  return found;
}
