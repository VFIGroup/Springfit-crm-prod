/**
 * The Help page's FAQs (help-faq.md), filtered by what the person may use. The help bot and Orbi
 * read the same file, through the same filter, so nobody is told about screens they can't open.
 */
import { readFileSync } from 'node:fs';
import { hasPermission } from '#utils/access-control.js';

/** "a, b" -> ['a', 'b']. */
export const permissionList = (text = '') =>
  String(text)
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);

/** No permissions listed = everyone; otherwise ANY of them. */
export const allowedFor = (actor, permissions = []) =>
  permissions.length === 0 || permissions.some((permission) => hasPermission(actor, permission));

function loadFaq() {
  const text = readFileSync(new URL('./help-faq.md', import.meta.url), 'utf8').replace(
    /<!--[\s\S]*?-->/g,
    '',
  );
  const groups = [];
  let group = null;
  let question = null;
  for (const line of text.split('\n')) {
    if (line.startsWith('# ')) {
      const [key, title] = line
        .slice(2)
        .split('|')
        .map((part) => part.trim());
      group = { key, title, questions: [] };
      groups.push(group);
      question = null;
    } else if (line.startsWith('## ') && group) {
      const [q, permissions = ''] = line.slice(3).split('|');
      question = {
        id: `${group.key}-${group.questions.length + 1}`,
        question: q.trim(),
        permissions: permissionList(permissions),
        answer: '',
      };
      group.questions.push(question);
    } else if (question) {
      question.answer += `${line}\n`;
    }
  }
  for (const item of groups) for (const entry of item.questions) entry.answer = entry.answer.trim();
  return groups;
}

export const FAQ_GROUPS = loadFaq();

/** The FAQs this person may see, grouped (groups with nothing left are dropped). */
export function faqFor(actor) {
  return FAQ_GROUPS.map((group) => ({
    key: group.key,
    title: group.title,
    questions: group.questions
      .filter((entry) => allowedFor(actor, entry.permissions))
      .map(({ id, question, answer }) => ({ id, question, answer })),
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
export function searchFaq(actor, query, limit = 4) {
  const wanted = new Set(words(query).filter((word) => !STOP.has(word)));
  if (wanted.size === 0) return [];
  return faqFor(actor)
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
