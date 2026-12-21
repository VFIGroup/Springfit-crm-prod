/**
 * Help content the Developer edits in the app (Developer → Help content):
 *   - HelpFaq: the Help page's questions and answers. help-faq.md is the starting set: questions
 *     in the file that aren't in the database yet are added when the server starts reading them.
 *   - WhatsNew: short notes after an update, shown on the Help page. whats-new.md works the same.
 *   - HelpQuestion: a question the help bot couldn't answer, sent by the person on purpose.
 * Items from the files are never deleted (only hidden), so they don't come back.
 */
import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

export const HELP_CONTENT_LIMITS = Object.freeze({
  question: 200,
  answer: 4000,
  title: 120,
  body: 4000,
  botQuestion: 500,
  botAnswer: 2000,
  permissions: 12,
});

export const BOT_QUESTION_REASONS = Object.freeze(['cant_help', 'not_helpful', 'other']);
export const BOT_QUESTION_STATUSES = Object.freeze([
  { key: 'new', label: 'New' },
  { key: 'added', label: 'Added to FAQ' },
  { key: 'dismissed', label: 'Dismissed' },
]);

const helpFaqSchema = new mongoose.Schema(
  {
    // From the file: "<group>:<question slug>". Added in the app: "app:<id>".
    key: { type: String, required: true, unique: true, maxlength: 240 },
    group: { type: String, required: true, maxlength: 40 },
    question: { type: String, required: true, trim: true, maxlength: HELP_CONTENT_LIMITS.question },
    answer: { type: String, required: true, trim: true, maxlength: HELP_CONTENT_LIMITS.answer },
    // Shown to people with ANY of these; empty = everyone.
    permissions: { type: [String], default: [] },
    order: { type: Number, default: 0 },
    hidden: { type: Boolean, default: false },
    fromFile: { type: Boolean, default: false },
    updatedBy: { type: ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
);
helpFaqSchema.index({ group: 1, order: 1 });

export const HelpFaq = mongoose.model('HelpFaq', helpFaqSchema);

const whatsNewSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true, maxlength: 240 },
    title: { type: String, required: true, trim: true, maxlength: HELP_CONTENT_LIMITS.title },
    body: { type: String, required: true, trim: true, maxlength: HELP_CONTENT_LIMITS.body },
    permissions: { type: [String], default: [] },
    publishedAt: { type: Date, required: true },
    hidden: { type: Boolean, default: false },
    fromFile: { type: Boolean, default: false },
    updatedBy: { type: ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
);
whatsNewSchema.index({ publishedAt: -1 });

export const WhatsNew = mongoose.model('WhatsNew', whatsNewSchema);

const helpQuestionSchema = new mongoose.Schema(
  {
    user: { type: ObjectId, ref: 'User', required: true },
    question: { type: String, required: true, trim: true, maxlength: HELP_CONTENT_LIMITS.botQuestion },
    answer: { type: String, trim: true, maxlength: HELP_CONTENT_LIMITS.botAnswer, default: '' },
    reason: { type: String, enum: BOT_QUESTION_REASONS, default: 'other' },
    status: { type: String, enum: BOT_QUESTION_STATUSES.map((item) => item.key), default: 'new' },
    // The help-bot run it came from (WhatsAppAiRun), if any.
    run: { type: ObjectId, ref: 'WhatsAppAiRun', default: null },
  },
  { timestamps: true },
);
helpQuestionSchema.index({ status: 1, createdAt: -1 });
helpQuestionSchema.index({ user: 1, createdAt: -1 });

export const HelpQuestion = mongoose.model('HelpQuestion', helpQuestionSchema);
