import mongoose from 'mongoose';

export const FEEDBACK_TYPES = Object.freeze([
  { key: 'suggestion', label: 'Suggestion' },
  { key: 'improvement', label: 'Improvement' },
  { key: 'problem', label: 'Problem' },
  { key: 'other', label: 'Other' },
]);

export const FEEDBACK_STATUSES = Object.freeze([
  { key: 'new', label: 'New' },
  { key: 'seen', label: 'Seen' },
  { key: 'planned', label: 'Planned' },
  { key: 'done', label: 'Done' },
  { key: 'not_now', label: 'Not now' },
]);

export const FEEDBACK_LIMITS = Object.freeze({
  title: 120,
  details: 4000,
  reply: 2000,
  screenshotBytes: 5 * 1024 * 1024,
  // A screenshot can be added this long after sending (the form sends it right after).
  screenshotWindowMs: 15 * 60 * 1000,
});

/** Feedback from the Help page: a suggestion, idea or problem for the Developer. */
const feedbackSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    type: { type: String, enum: FEEDBACK_TYPES.map((item) => item.key), required: true },
    title: { type: String, required: true, trim: true, maxlength: FEEDBACK_LIMITS.title },
    details: { type: String, trim: true, maxlength: FEEDBACK_LIMITS.details, default: '' },
    // The page it is about (filled in from where the person was).
    page: { type: String, trim: true, maxlength: 200, default: '' },
    screenshot: {
      type: new mongoose.Schema({ file: String, mime: String, bytes: Number }, { _id: false }),
      default: null,
    },
    status: {
      type: String,
      enum: FEEDBACK_STATUSES.map((item) => item.key),
      default: 'new',
    },
    reply: { type: String, trim: true, maxlength: FEEDBACK_LIMITS.reply, default: '' },
    repliedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    repliedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

feedbackSchema.index({ user: 1, createdAt: -1 });
feedbackSchema.index({ status: 1, createdAt: -1 });

export const Feedback = mongoose.model('Feedback', feedbackSchema);

/** One document (key 'help'): who "Message the developer" opens a chat with. */
const helpSettingsSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true },
    contactUser: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
);

export const HelpSettings = mongoose.model('HelpSettings', helpSettingsSchema);
