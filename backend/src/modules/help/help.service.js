/**
 * The Help page: FAQs, the help contact ("Message the developer") and feedback for the Developer.
 * Every feedback item is emailed to the people who manage feedback (the Developer); the sender
 * sees its status and the reply under My feedback.
 */
import { randomUUID } from 'node:crypto';
import { PERMISSIONS } from '#constants/permissions.js';
import { NOTIFICATION_TYPES } from '#modules/notification/notification.model.js';
import { notify } from '#modules/notification/notification.service.js';
import { Role } from '#modules/role/role.model.js';
import { User } from '#modules/user/user.model.js';
import { fileLink, saveFile } from '#services/file-storage.js';
import { hasPermission } from '#utils/access-control.js';
import { ApiError } from '#utils/api-error.js';
import { WhatsAppAiRun } from '#modules/whatsapp/ai/ai.model.js';
import { faqFor, whatsNewFor } from './help-content.js';
import { HelpQuestion } from './help-content.model.js';
import { FEEDBACK_LIMITS, FEEDBACK_STATUSES, FEEDBACK_TYPES, Feedback, HelpSettings } from './help.model.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const PER_DAY = 20;
const typeLabel = (key) => FEEDBACK_TYPES.find((item) => item.key === key)?.label ?? key;
const statusLabel = (key) => FEEDBACK_STATUSES.find((item) => item.key === key)?.label ?? key;

const IMAGE_KINDS = [
  {
    mime: 'image/png',
    ext: 'png',
    magic: (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47,
  },
  { mime: 'image/jpeg', ext: 'jpg', magic: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  {
    mime: 'image/webp',
    ext: 'webp',
    magic: (b) => b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP',
  },
];
export const SCREENSHOT_TYPES = IMAGE_KINDS.map((kind) => kind.mime);

// ---- FAQs and the help contact -----------------------------------------------------------------

export const getFaq = async (actor) => ({ groups: await faqFor(actor) });

// ---- What's new and the first-login tour ----------------------------------------------------------

async function seenFields(actor) {
  const user = await User.findById(actor.id).select('whatsNewSeenAt createdAt').lean();
  return { seenAt: user?.whatsNewSeenAt ?? null, createdAt: user?.createdAt ?? null };
}

/** The notes this person may see, and how many are new to them (the dot on Help). */
export async function getWhatsNew(actor) {
  return whatsNewFor(actor, await seenFields(actor));
}

export async function markWhatsNewSeen(actor, now = new Date()) {
  await User.updateOne({ _id: actor.id }, { $set: { whatsNewSeenAt: now } });
  return { seenAt: now };
}

/** Finished or skipped the tour: it doesn't open by itself again (Help can open it). */
export async function finishTour(actor, now = new Date()) {
  await User.updateOne({ _id: actor.id }, { $set: { tourDoneAt: now } });
  return { tourDoneAt: now };
}

// ---- The help bot: 👍 / 👎 and questions sent to the developer -------------------------------------

const BOT_QUESTIONS_PER_DAY = 20;

/** The person's own help-bot run from the last day (their 👍 / 👎 and shared questions point at it). */
async function ownBotRun(actor, runId, now) {
  if (!runId) return null;
  return WhatsAppAiRun.findOne({
    _id: runId,
    by: actor.id,
    kind: 'orbi',
    helpBot: { $exists: true, $ne: null },
    createdAt: { $gte: new Date(now.getTime() - DAY_MS) },
  });
}

export async function rateBotAnswer(actor, { runId, value }, now = new Date()) {
  const run = await ownBotRun(actor, runId, now);
  if (!run) throw ApiError.notFound('Answer not found');
  run.helpBot.rating = value;
  await run.save();
  return { rating: value };
}

/** "Send this question to the developer": kept only because the person chose to send it. */
export async function shareBotQuestion(actor, { runId, question, answer }, now = new Date()) {
  const recent = await HelpQuestion.countDocuments({
    user: actor.id,
    createdAt: { $gte: new Date(now.getTime() - DAY_MS) },
  });
  if (recent >= BOT_QUESTIONS_PER_DAY) {
    throw ApiError.tooManyRequests(`You can send ${BOT_QUESTIONS_PER_DAY} a day.`, {
      code: 'HELP_QUESTION_LIMIT',
    });
  }
  const run = await ownBotRun(actor, runId, now);
  const reason = run?.helpBot?.needPerson
    ? 'cant_help'
    : run?.helpBot?.rating === 'down'
      ? 'not_helpful'
      : 'other';
  const item = await HelpQuestion.create({
    user: actor.id,
    question,
    answer: answer ?? '',
    reason,
    run: run?._id ?? null,
  });
  return { id: String(item._id) };
}

/** Active people whose role can manage feedback (the Developer). */
async function feedbackManagers() {
  const roles = await Role.find({ permissions: PERMISSIONS.FEEDBACK_MANAGE }).select('_id').lean();
  return User.find({ role: { $in: roles.map((role) => role._id) }, isActive: true })
    .select('name')
    .sort({ createdAt: 1 })
    .lean();
}

/** Who "Message the developer" opens a chat with: the chosen person, else the first Developer. */
export async function helpContact() {
  const settings = await HelpSettings.findOne({ key: 'help' }).lean();
  if (settings?.contactUser) {
    const chosen = await User.findOne({ _id: settings.contactUser, isActive: true }).select('name').lean();
    if (chosen) return { id: String(chosen._id), name: chosen.name };
  }
  const [first] = await feedbackManagers();
  return first ? { id: String(first._id), name: first.name } : null;
}

export async function setHelpContact(userId) {
  const user = await User.findOne({ _id: userId, isActive: true }).select('name').lean();
  if (!user) throw ApiError.badRequest('Choose an active person.', { code: 'HELP_CONTACT_INVALID' });
  await HelpSettings.updateOne({ key: 'help' }, { $set: { contactUser: user._id } }, { upsert: true });
  return { id: String(user._id), name: user.name };
}

// ---- Feedback ----------------------------------------------------------------------------------

function toFeedbackDTO(item, { withSender = false } = {}) {
  return {
    id: String(item._id),
    type: item.type,
    title: item.title,
    details: item.details,
    page: item.page,
    status: item.status,
    reply: item.reply || null,
    repliedAt: item.repliedAt,
    repliedBy: item.repliedBy?.name ? { id: String(item.repliedBy._id), name: item.repliedBy.name } : null,
    hasScreenshot: Boolean(item.screenshot?.file),
    createdAt: item.createdAt,
    ...(withSender && {
      from: item.user
        ? {
            id: String(item.user._id),
            name: item.user.name,
            role: item.user.role?.name ?? null,
            team: item.user.team?.name ?? null,
          }
        : null,
    }),
  };
}

export async function createFeedback(actor, { type, title, details = '', page = '' }) {
  const recent = await Feedback.countDocuments({
    user: actor.id,
    createdAt: { $gte: new Date(Date.now() - DAY_MS) },
  });
  if (recent >= PER_DAY) {
    throw ApiError.tooManyRequests(`You can send ${PER_DAY} a day. Thank you for all of them!`, {
      code: 'FEEDBACK_LIMIT',
    });
  }
  const item = await Feedback.create({ user: actor.id, type, title, details, page });
  const sender = await User.findById(actor.id)
    .select('name role team')
    .populate('role', 'name')
    .populate('team', 'name')
    .lean();
  const managers = (await feedbackManagers())
    .map((user) => String(user._id))
    .filter((id) => id !== String(actor.id));
  const who = [sender?.name ?? actor.name, sender?.role?.name, sender?.team?.name].filter(Boolean).join(', ');
  notify(managers, {
    type: NOTIFICATION_TYPES.FEEDBACK_NEW,
    title: `${typeLabel(type)}: ${title}`.slice(0, 200),
    body: `From ${who}${details ? `: ${details}` : ''}`.slice(0, 500),
    actor: actor.id,
    data: { link: `/developer/feedback?item=${item._id}`, feedback: String(item._id) },
    email: {
      lines: [`From ${who}`, page ? `Page: ${page}` : '', details || '(no details)'],
    },
  });
  return toFeedbackDTO(item);
}

/** The screenshot for feedback just sent (the sender only, once, soon after sending). */
export async function addScreenshot(actor, feedbackId, buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 100) {
    throw ApiError.badRequest('No picture received.', { code: 'SCREENSHOT_MISSING' });
  }
  if (buffer.length > FEEDBACK_LIMITS.screenshotBytes) {
    throw ApiError.badRequest('The picture is too large (5 MB at most).', { code: 'SCREENSHOT_TOO_LARGE' });
  }
  const kind = IMAGE_KINDS.find((candidate) => candidate.magic(buffer));
  if (!kind) throw ApiError.badRequest('Only PNG, JPEG or WebP pictures.', { code: 'SCREENSHOT_TYPE' });
  const item = await Feedback.findOne({ _id: feedbackId, user: actor.id });
  if (!item) throw ApiError.notFound('Feedback not found');
  if (item.screenshot?.file || Date.now() - item.createdAt.getTime() > FEEDBACK_LIMITS.screenshotWindowMs) {
    throw ApiError.conflict('A picture can only be added when sending.', { code: 'SCREENSHOT_CLOSED' });
  }
  const now = new Date();
  const file = `feedback/${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, '0')}/${randomUUID()}.${kind.ext}`;
  await saveFile(file, buffer, { contentType: kind.mime });
  item.screenshot = { file, mime: kind.mime, bytes: buffer.length };
  await item.save();
  return { hasScreenshot: true };
}

/** A short-lived link to the screenshot: for the sender and the Developer. */
export async function screenshotLink(actor, feedbackId) {
  const item = await Feedback.findById(feedbackId).lean();
  const allowed =
    item && (String(item.user) === String(actor.id) || hasPermission(actor, PERMISSIONS.FEEDBACK_MANAGE));
  if (!allowed || !item.screenshot?.file) throw ApiError.notFound('No picture');
  return fileLink(item.screenshot.file, { contentType: item.screenshot.mime });
}

export async function myFeedback(actor) {
  const items = await Feedback.find({ user: actor.id })
    .sort({ createdAt: -1 })
    .limit(50)
    .populate('repliedBy', 'name')
    .lean();
  return { items: items.map((item) => toFeedbackDTO(item)) };
}

/** The Developer's inbox: newest first, with counts by status. */
export async function listFeedback({ status, type, page = 1, limit = 30 }) {
  const filter = { ...(status && { status }), ...(type && { type }) };
  const [items, total, counts] = await Promise.all([
    Feedback.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate({
        path: 'user',
        select: 'name role team',
        populate: [
          { path: 'role', select: 'name' },
          { path: 'team', select: 'name' },
        ],
      })
      .populate('repliedBy', 'name')
      .lean(),
    Feedback.countDocuments(filter),
    Feedback.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
  ]);
  return {
    items: items.map((item) => toFeedbackDTO(item, { withSender: true })),
    total,
    page,
    limit,
    counts: Object.fromEntries(
      FEEDBACK_STATUSES.map((item) => [item.key, counts.find((row) => row._id === item.key)?.count ?? 0]),
    ),
  };
}

export const newFeedbackCount = () => Feedback.countDocuments({ status: 'new' });

/** Status and reply. The sender is told in the app when either changes. */
export async function updateFeedback(actor, feedbackId, { status, reply }) {
  const item = await Feedback.findById(feedbackId);
  if (!item) throw ApiError.notFound('Feedback not found');
  const statusChanged = status !== undefined && status !== item.status;
  const replyChanged = reply !== undefined && reply.trim() !== (item.reply ?? '');
  if (statusChanged) item.status = status;
  if (replyChanged) {
    item.reply = reply.trim();
    item.repliedBy = actor.id;
    item.repliedAt = new Date();
  }
  await item.save();
  // "Seen" alone isn't news for the sender; a decision or a reply is.
  if (replyChanged || (statusChanged && status !== 'seen')) {
    notify([item.user], {
      type: NOTIFICATION_TYPES.FEEDBACK_UPDATED,
      title: `Your ${typeLabel(item.type).toLowerCase()}: ${statusLabel(item.status)}`.slice(0, 200),
      body: (replyChanged && item.reply ? `${actor.name}: ${item.reply}` : item.title).slice(0, 500),
      actor: actor.id,
      data: { link: '/help?tab=feedback' },
    });
  }
  await item.populate('repliedBy', 'name');
  return toFeedbackDTO(item.toObject());
}
