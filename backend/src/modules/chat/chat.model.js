import mongoose from 'mongoose';
import { CONVERSATION_TYPES, MEMBER_ROLES, MESSAGE_KINDS } from '#constants/chat.js';

const { ObjectId } = mongoose.Schema.Types;

/**
 * A chat between staff: a direct chat (exactly two people, one per pair: `directKey`) or a
 * group. `members` are the people who can read it now; someone removed from a group loses access.
 * Nothing here holds phone numbers or emails.
 */
const conversationSchema = new mongoose.Schema(
  {
    type: { type: String, enum: Object.values(CONVERSATION_TYPES), required: true },
    name: { type: String, default: '', trim: true, maxlength: 60 },
    createdBy: { type: ObjectId, ref: 'User', required: true },
    // "<smaller user id>:<larger user id>" for direct chats, so a pair never gets two chats.
    directKey: { type: String, default: undefined },
    members: [
      {
        _id: false,
        user: { type: ObjectId, ref: 'User', required: true },
        role: { type: String, enum: Object.values(MEMBER_ROLES), default: MEMBER_ROLES.MEMBER },
        joinedAt: { type: Date, default: Date.now },
        // Everything sent before this is read. Also drives the "seen" ticks.
        lastReadAt: { type: Date, default: Date.now },
        pinned: { type: Boolean, default: false },
        mutedUntil: { type: Date, default: null },
      },
    ],
    // For the chat list: sorted by this, no need to look at messages.
    lastMessage: {
      _id: false,
      message: { type: ObjectId, default: null },
      sender: { type: ObjectId, ref: 'User', default: null },
      preview: { type: String, default: '' },
    },
    lastMessageAt: { type: Date, default: Date.now },
  },
  { timestamps: true },
);

conversationSchema.index({ 'members.user': 1, lastMessageAt: -1 });
conversationSchema.index(
  { directKey: 1 },
  { unique: true, partialFilterExpression: { directKey: { $type: 'string' } } },
);

const reactionSchema = new mongoose.Schema({
  _id: false,
  emoji: { type: String, required: true, maxlength: 32 },
  users: [{ type: ObjectId, ref: 'User' }],
});

const attachmentSchema = new mongoose.Schema({
  _id: false,
  file: { type: ObjectId, ref: 'ChatFile', required: true },
});

const messageSchema = new mongoose.Schema(
  {
    conversation: { type: ObjectId, ref: 'ChatConversation', required: true },
    kind: { type: String, enum: Object.values(MESSAGE_KINDS), default: MESSAGE_KINDS.TEXT },
    sender: { type: ObjectId, ref: 'User', default: null },
    text: { type: String, default: '', maxlength: 3000 },
    replyTo: { type: ObjectId, ref: 'ChatMessage', default: null },
    attachments: [attachmentSchema],
    reactions: [reactionSchema],
    // People tagged with @name (always members of the chat, never the sender).
    mentions: [{ type: ObjectId, ref: 'User' }],
    forwarded: { type: Boolean, default: false },
    pinnedAt: { type: Date, default: null },
    pinnedBy: { type: ObjectId, ref: 'User', default: null },
    editedAt: { type: Date, default: null },
    deletedAt: { type: Date, default: null },
    deletedBy: { type: ObjectId, ref: 'User', default: null },
    // Chosen by the sender's browser, so sending twice (a retry) saves once.
    clientId: { type: String, default: undefined, maxlength: 64 },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

messageSchema.index({ conversation: 1, _id: -1 });
messageSchema.index({ conversation: 1, createdAt: -1 });
messageSchema.index(
  { conversation: 1, pinnedAt: -1 },
  { partialFilterExpression: { pinnedAt: { $type: 'date' } } },
);
messageSchema.index(
  { conversation: 1, sender: 1, clientId: 1 },
  { unique: true, partialFilterExpression: { clientId: { $type: 'string' } } },
);

/** A photo or PDF sent in a chat. Never public: links are handed out after a membership check. */
const fileSchema = new mongoose.Schema(
  {
    conversation: { type: ObjectId, ref: 'ChatConversation', required: true },
    uploadedBy: { type: ObjectId, ref: 'User', required: true },
    name: { type: String, default: '', maxlength: 120 },
    file: { type: String, required: true },
    mime: { type: String, required: true },
    bytes: { type: Number, required: true },
    // Set when a message uses it; an unattached file is only visible to who uploaded it.
    message: { type: ObjectId, ref: 'ChatMessage', default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

fileSchema.index({ conversation: 1, message: 1 });

/** What the writing helper cost: tokens and mode only, never the text. */
const aiUsageSchema = new mongoose.Schema(
  {
    user: { type: ObjectId, ref: 'User', required: true },
    mode: { type: String, required: true },
    model: { type: String, required: true },
    input: { type: Number, default: 0 },
    output: { type: Number, default: 0 },
    ok: { type: Boolean, default: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
aiUsageSchema.index({ user: 1, createdAt: -1 });

export const ChatConversation = mongoose.model('ChatConversation', conversationSchema);
export const ChatMessage = mongoose.model('ChatMessage', messageSchema);
export const ChatFile = mongoose.model('ChatFile', fileSchema);
export const ChatAiUsage = mongoose.model('ChatAiUsage', aiUsageSchema);
