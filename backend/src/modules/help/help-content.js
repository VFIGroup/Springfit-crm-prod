/**
 * The Help page's FAQs and What's new, filtered by what the person may use. The help bot and Orbi
 * read the same FAQs through the same filter, so nobody is told about screens they can't open.
 *
 * Both live in the database (the Developer edits them in Developer → Help content). help-faq.md
 * and whats-new.md are the starting set: anything in a file that the database doesn't have yet is
 * added the first time this server reads them. Edited or hidden items stay as the Developer left
 * them.
 */
import { readFileSync } from 'node:fs';
import { logger } from '#config/logger.js';
import { hasPermission } from '#utils/access-control.js';
import { HelpFaq, WhatsNew } from './help-content.model.js';

const CACHE_MS = 30 * 1000;

/** "a, b" -> ['a', 'b']. */
export const permissionList = (text = '') =>
  String(text)
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);

/** No permissions listed = everyone; otherwise ANY of them. */
export const allowedFor = (actor, permissions = []) =>
  permissions.length === 0 || permissions.some((permission) => hasPermission(actor, permission));

export const slug = (text) =>
  String(text)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 120);

const readDoc = (name) =>
  readFileSync(new URL(`./${name}`, import.meta.url), 'utf8').replace(/<!--[\s\S]*?-->/g, '');

/** help-faq.md → groups (in file order) and questions. */
function parseFaqFile() {
  const groups = [];
  const questions = [];
  let group = null;
  let question = null;
  for (const line of readDoc('help-faq.md').split('\n')) {
    if (line.startsWith('# ')) {
      const [key, title] = line
        .slice(2)
        .split('|')
        .map((part) => part.trim());
      group = { key, title };
      groups.push(group);
      question = null;
    } else if (line.startsWith('## ') && group) {
      const [text, permissions = ''] = line.slice(3).split('|');
      question = {
        key: `${group.key}:${slug(text)}`,
        group: group.key,
        question: text.trim(),
        permissions: permissionList(permissions),
        answer: '',
        order: questions.length * 10,
      };
      questions.push(question);
    } else if (question) {
      question.answer += `${line}\n`;
    }
  }
  for (const entry of questions) entry.answer = entry.answer.trim();
  return { groups, questions };
}

/** whats-new.md → notes, newest first ("## YYYY-MM-DD | Title | permissions"). */
function parseWhatsNewFile() {
  const notes = [];
  let note = null;
  for (const line of readDoc('whats-new.md').split('\n')) {
    if (line.startsWith('## ')) {
      const [date, title, permissions = ''] = line
        .slice(3)
        .split('|')
        .map((part) => part.trim());
      note = { date, title, permissions: permissionList(permissions), body: '' };
      notes.push(note);
    } else if (note) {
      note.body += `${line}\n`;
    }
  }
  // Noon in India on that day; notes higher up the file count as a little newer.
  return notes.map((entry, index) => ({
    key: `${entry.date}:${slug(entry.title)}`,
    title: entry.title,
    body: entry.body.trim(),
    permissions: entry.permissions,
    publishedAt: new Date(new Date(`${entry.date}T12:00:00+05:30`).getTime() + (notes.length - index) * 1000),
  }));
}

const FAQ_FILE = parseFaqFile();
const WHATS_NEW_FILE = parseWhatsNewFile();

/** The FAQ groups, in order (from help-faq.md). */
export const FAQ_GROUPS = Object.freeze(FAQ_FILE.groups.map((group) => Object.freeze({ ...group })));
const groupKeys = new Set(FAQ_GROUPS.map((group) => group.key));
export const isFaqGroup = (key) => groupKeys.has(key);

/** Adds what the files have and the database doesn't (by key). Never changes existing items. */
async function addFromFiles() {
  const insert = (items) =>
    items.map((item) => ({
      updateOne: {
        filter: { key: item.key },
        update: { $setOnInsert: { ...item, fromFile: true } },
        upsert: true,
      },
    }));
  await Promise.all([
    FAQ_FILE.questions.length > 0 && HelpFaq.bulkWrite(insert(FAQ_FILE.questions), { ordered: false }),
    WHATS_NEW_FILE.length > 0 && WhatsNew.bulkWrite(insert(WHATS_NEW_FILE), { ordered: false }),
  ]);
}

let cache = { at: 0, faqs: null, notes: null, synced: false };

/** Call after an edit so the next read sees it. */
export function resetHelpContentCache() {
  cache = { ...cache, at: 0, faqs: null, notes: null };
}

async function load() {
  if (cache.faqs && Date.now() - cache.at < CACHE_MS) return cache;
  if (!cache.synced) {
    try {
      await addFromFiles();
      cache.synced = true;
    } catch (error) {
      logger.error({ err: error }, 'Could not add the help files to the database');
    }
  }
  const [faqs, notes] = await Promise.all([
    HelpFaq.find({ hidden: false }).sort({ order: 1, _id: 1 }).lean(),
    WhatsNew.find({ hidden: false }).sort({ publishedAt: -1 }).limit(100).lean(),
  ]);
  // Nothing at all after a sync means the database was cleared (tests): sync again next time.
  if (faqs.length === 0) cache.synced = false;
  cache = { ...cache, at: Date.now(), faqs, notes };
  return cache;
}

/** Makes sure the files' items are in the database (the editor lists straight from it). */
export async function ensureHelpContent() {
  await load();
}

const faqView = (item) => ({ id: String(item._id), question: item.question, answer: item.answer });

/** The FAQs this person may see, grouped (groups with nothing left are dropped). */
export async function faqFor(actor) {
  const { faqs } = await load();
  const visible = faqs.filter((item) => allowedFor(actor, item.permissions));
  return FAQ_GROUPS.map((group) => ({
    key: group.key,
    title: group.title,
    questions: visible.filter((item) => item.group === group.key).map(faqView),
  })).filter((group) => group.questions.length > 0);
}

const words = (text) =>
  String(text ?? '')
    .toLowerCase()
    .match(/[a-z0-9]+/g) ?? [];
const STOP = new Set([
  'a',
  'an',
  'the',
  'i',
  'my',
  'do',
  'how',
  'what',
  'is',
  'to',
  'can',
  'in',
  'of',
  'it',
  'me',
  'why',
  'where',
  'does',
]);

/** The best few FAQs for a question (simple word overlap), from what this person may see. */
export async function searchFaq(actor, query, limit = 4) {
  const wanted = new Set(words(query).filter((word) => !STOP.has(word)));
  if (wanted.size === 0) return [];
  return (await faqFor(actor))
    .flatMap((group) => group.questions.map((entry) => ({ ...entry, group: group.title })))
    .map((entry) => {
      const inQuestion = words(entry.question).filter((word) => wanted.has(word)).length;
      const inAnswer = words(entry.answer).filter((word) => wanted.has(word)).length;
      return { entry, score: inQuestion * 3 + Math.min(inAnswer, 6) };
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((item) => item.entry);
}

/**
 * What's new for this person: the latest notes they may see, and how many arrived since they last
 * looked (or since their account was made, so new staff don't start with a pile).
 */
export async function whatsNewFor(actor, { seenAt = null, createdAt = null } = {}) {
  const { notes } = await load();
  const visible = notes.filter((note) => allowedFor(actor, note.permissions)).slice(0, 20);
  const since = Math.max(
    seenAt ? new Date(seenAt).getTime() : 0,
    createdAt ? new Date(createdAt).getTime() : 0,
  );
  const isNew = (note) => new Date(note.publishedAt).getTime() > since;
  return {
    items: visible.map((note) => ({
      id: String(note._id),
      title: note.title,
      body: note.body,
      publishedAt: note.publishedAt,
      isNew: isNew(note),
    })),
    unseen: visible.filter(isNew).length,
  };
}
