/**
 * Developer → Help content (feedback.manage): edit the FAQs and What's new, and see how the help
 * bot is doing (questions asked, how many it couldn't answer, 👍 / 👎) with the questions people
 * chose to send.
 */
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { ALL_PERMISSIONS, COMPUTED_PERMISSIONS } from '#constants/permissions.js';
import { WhatsAppAiRun } from '#modules/whatsapp/ai/ai.model.js';
import { ApiError } from '#utils/api-error.js';
import { FAQ_GROUPS, ensureHelpContent, isFaqGroup, resetHelpContentCache } from './help-content.js';
import { BOT_QUESTION_STATUSES, HelpFaq, HelpQuestion, WhatsNew } from './help-content.model.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const KNOWN_PERMISSIONS = new Set([...ALL_PERMISSIONS, ...Object.values(COMPUTED_PERMISSIONS)]);

function checkPermissions(permissions) {
  const unknown = (permissions ?? []).filter((permission) => !KNOWN_PERMISSIONS.has(permission));
  if (unknown.length > 0) {
    throw ApiError.badRequest(`Unknown permission: ${unknown.join(', ')}`, { code: 'UNKNOWN_PERMISSION' });
  }
  return [...new Set(permissions ?? [])];
}

const faqAdminView = (item) => ({
  id: String(item._id),
  group: item.group,
  question: item.question,
  answer: item.answer,
  permissions: item.permissions ?? [],
  order: item.order,
  hidden: item.hidden,
  fromFile: item.fromFile,
  updatedAt: item.updatedAt,
});

// ---- FAQs ---------------------------------------------------------------------------------------

/** Every FAQ, hidden ones too, in each group's order. */
export async function listFaqAdmin() {
  await ensureHelpContent();
  const items = await HelpFaq.find().sort({ order: 1, _id: 1 }).lean();
  return { groups: FAQ_GROUPS, items: items.map(faqAdminView) };
}

function checkGroup(group) {
  if (!isFaqGroup(group)) throw ApiError.badRequest('Unknown group', { code: 'UNKNOWN_GROUP' });
}

export async function createFaq(actor, { group, question, answer, permissions }) {
  checkGroup(group);
  const last = await HelpFaq.findOne({ group }).sort({ order: -1 }).select('order').lean();
  const item = await HelpFaq.create({
    key: `app:${randomUUID()}`,
    group,
    question,
    answer,
    permissions: checkPermissions(permissions),
    order: (last?.order ?? 0) + 10,
    updatedBy: actor.id,
  });
  resetHelpContentCache();
  return faqAdminView(item.toObject());
}

export async function updateFaq(actor, id, changes) {
  const item = await HelpFaq.findById(id);
  if (!item) throw ApiError.notFound('Question not found');
  if (changes.group !== undefined && changes.group !== item.group) {
    checkGroup(changes.group);
    const last = await HelpFaq.findOne({ group: changes.group }).sort({ order: -1 }).select('order').lean();
    item.group = changes.group;
    item.order = (last?.order ?? 0) + 10;
  }
  if (changes.question !== undefined) item.question = changes.question;
  if (changes.answer !== undefined) item.answer = changes.answer;
  if (changes.permissions !== undefined) item.permissions = checkPermissions(changes.permissions);
  if (changes.hidden !== undefined) item.hidden = changes.hidden;
  item.updatedBy = actor.id;
  await item.save();
  resetHelpContentCache();
  return faqAdminView(item.toObject());
}

/** Moves a question one place up or down within its group. */
export async function moveFaq(actor, id, direction) {
  const item = await HelpFaq.findById(id);
  if (!item) throw ApiError.notFound('Question not found');
  const siblings = await HelpFaq.find({ group: item.group }).sort({ order: 1, _id: 1 }).lean();
  const index = siblings.findIndex((entry) => entry._id.equals(item._id));
  const other = direction === 'up' ? index - 1 : index + 1;
  if (other < 0 || other >= siblings.length) return listFaqAdmin();
  // Swap the two, then number the whole group again (10, 20, 30…) so equal orders can't stick.
  [siblings[index], siblings[other]] = [siblings[other], siblings[index]];
  await HelpFaq.bulkWrite(
    siblings.map((entry, position) => ({
      updateOne: {
        filter: { _id: entry._id },
        update: {
          $set: { order: (position + 1) * 10, ...(entry._id.equals(item._id) && { updatedBy: actor.id }) },
        },
      },
    })),
  );
  resetHelpContentCache();
  return listFaqAdmin();
}

// ---- What's new ---------------------------------------------------------------------------------

const noteAdminView = (note) => ({
  id: String(note._id),
  title: note.title,
  body: note.body,
  permissions: note.permissions ?? [],
  publishedAt: note.publishedAt,
  hidden: note.hidden,
  fromFile: note.fromFile,
  updatedAt: note.updatedAt,
});

export async function listWhatsNewAdmin() {
  await ensureHelpContent();
  const notes = await WhatsNew.find().sort({ publishedAt: -1 }).limit(200).lean();
  return { items: notes.map(noteAdminView) };
}

/** A new note goes out now: everyone it's for sees a dot on Help. */
export async function createWhatsNew(actor, { title, body, permissions }) {
  const note = await WhatsNew.create({
    key: `app:${randomUUID()}`,
    title,
    body,
    permissions: checkPermissions(permissions),
    publishedAt: new Date(),
    updatedBy: actor.id,
  });
  resetHelpContentCache();
  return noteAdminView(note.toObject());
}

export async function updateWhatsNew(actor, id, changes) {
  const note = await WhatsNew.findById(id);
  if (!note) throw ApiError.notFound('Note not found');
  if (changes.title !== undefined) note.title = changes.title;
  if (changes.body !== undefined) note.body = changes.body;
  if (changes.permissions !== undefined) note.permissions = checkPermissions(changes.permissions);
  if (changes.hidden !== undefined) note.hidden = changes.hidden;
  note.updatedBy = actor.id;
  await note.save();
  resetHelpContentCache();
  return noteAdminView(note.toObject());
}

// ---- The help bot -------------------------------------------------------------------------------

/** How the help bot did over the last `days` days (counts only; no text). */
export async function botStats({ days = 30, now = new Date() } = {}) {
  const since = new Date(now.getTime() - days * DAY_MS);
  const [row] = await WhatsAppAiRun.aggregate([
    { $match: { kind: 'orbi', createdAt: { $gte: since }, helpBot: { $exists: true, $ne: null } } },
    {
      $group: {
        _id: null,
        asked: { $sum: 1 },
        couldntHelp: { $sum: { $cond: ['$helpBot.needPerson', 1, 0] } },
        up: { $sum: { $cond: [{ $eq: ['$helpBot.rating', 'up'] }, 1, 0] } },
        down: { $sum: { $cond: [{ $eq: ['$helpBot.rating', 'down'] }, 1, 0] } },
        costUsd: { $sum: '$costUsd' },
      },
    },
  ]);
  const [shared, waiting] = await Promise.all([
    HelpQuestion.countDocuments({ createdAt: { $gte: since } }),
    HelpQuestion.countDocuments({ status: 'new' }),
  ]);
  return {
    days,
    asked: row?.asked ?? 0,
    couldntHelp: row?.couldntHelp ?? 0,
    up: row?.up ?? 0,
    down: row?.down ?? 0,
    costUsd: Math.round((row?.costUsd ?? 0) * 10000) / 10000,
    shared,
    waiting,
  };
}

const questionView = (item) => ({
  id: String(item._id),
  question: item.question,
  answer: item.answer || '',
  reason: item.reason,
  status: item.status,
  createdAt: item.createdAt,
  user: item.user
    ? {
        id: String(item.user._id),
        name: item.user.name,
        role: item.user.role?.name ?? null,
      }
    : null,
});

export async function listBotQuestions({ status, page = 1, limit = 20 } = {}) {
  const filter = status ? { status } : {};
  const [items, total, byStatus] = await Promise.all([
    HelpQuestion.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate({ path: 'user', select: 'name role', populate: { path: 'role', select: 'name' } })
      .lean(),
    HelpQuestion.countDocuments(filter),
    HelpQuestion.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
  ]);
  const counts = Object.fromEntries(BOT_QUESTION_STATUSES.map((item) => [item.key, 0]));
  for (const row of byStatus) counts[row._id] = row.count;
  return { items: items.map(questionView), total, page, limit, counts };
}

export async function updateBotQuestion(id, { status }) {
  if (!mongoose.isValidObjectId(id)) throw ApiError.notFound('Question not found');
  const item = await HelpQuestion.findByIdAndUpdate(id, { $set: { status } }, { returnDocument: 'after' })
    .populate({ path: 'user', select: 'name role', populate: { path: 'role', select: 'name' } })
    .lean();
  if (!item) throw ApiError.notFound('Question not found');
  return questionView(item);
}

export const newBotQuestionCount = () => HelpQuestion.countDocuments({ status: 'new' });
