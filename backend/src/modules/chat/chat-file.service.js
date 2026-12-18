/**
 * Photos and PDFs sent in chats. Never public: a person gets a short-lived link only if they are
 * in the chat the file belongs to (and the message hasn't been deleted).
 */
import { randomUUID } from 'node:crypto';
import { MAX_CHAT_FILE_BYTES } from '#constants/chat.js';
import { fileLink, saveFile } from '#services/file-storage.js';
import { ApiError } from '#utils/api-error.js';
import { ChatConversation, ChatFile, ChatMessage } from './chat.model.js';

const KINDS = [
  { mime: 'image/jpeg', ext: 'jpg', magic: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  {
    mime: 'image/png',
    ext: 'png',
    magic: (b) => b[0] === 0x89 && b.subarray(1, 4).toString() === 'PNG',
  },
  {
    mime: 'image/webp',
    ext: 'webp',
    magic: (b) => b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP',
  },
  { mime: 'application/pdf', ext: 'pdf', magic: (b) => b.subarray(0, 5).toString() === '%PDF-' },
];

/** Content types the upload route accepts (the bytes are checked as well). */
export const CHAT_FILE_TYPES = Object.freeze(KINDS.map((kind) => kind.mime));

const cleanName = (name) =>
  String(name ?? '')
    .replace(/[^\w .()-]+/g, '')
    .trim()
    .slice(0, 120);

async function memberChat(actor, conversationId) {
  const conversation = await ChatConversation.findOne({ _id: conversationId, 'members.user': actor.id })
    .select('_id')
    .lean();
  if (!conversation) throw ApiError.notFound('Chat not found', { code: 'CHAT_NOT_FOUND' });
  return conversation;
}

/** Saves an uploaded photo or PDF (raw bytes) to a chat. It is sent with the next message. */
export async function saveChatFile(actor, conversationId, buffer, { name = '' } = {}) {
  await memberChat(actor, conversationId);
  if (!Buffer.isBuffer(buffer) || buffer.length < 100) {
    throw ApiError.badRequest('No file received. Choose the file again.', { code: 'FILE_MISSING' });
  }
  if (buffer.length > MAX_CHAT_FILE_BYTES) {
    throw ApiError.badRequest('That file is too large (4 MB at most)', { code: 'FILE_TOO_LARGE' });
  }
  const type = KINDS.find((candidate) => candidate.magic(buffer));
  if (!type) {
    throw ApiError.badRequest('Only photos (JPEG, PNG or WebP) and PDF files can be sent', {
      code: 'FILE_TYPE',
    });
  }
  const now = new Date();
  const month = String(now.getUTCMonth() + 1).padStart(2, '0');
  const file = `chat-files/${now.getUTCFullYear()}/${month}/${randomUUID()}.${type.ext}`;
  await saveFile(file, buffer, { contentType: type.mime });
  const doc = await ChatFile.create({
    conversation: conversationId,
    uploadedBy: actor.id,
    name: cleanName(name),
    file,
    mime: type.mime,
    bytes: buffer.length,
  });
  return { id: String(doc._id), name: doc.name, mime: doc.mime, bytes: doc.bytes };
}

/** A short-lived link to a file, after checking the person is in the chat: { id, url, expiresAt, mime, name }. */
export async function chatFileLink(actor, id) {
  const doc = await ChatFile.findById(id).lean();
  if (!doc) throw ApiError.notFound('File not found');
  await memberChat(actor, doc.conversation).catch(() => {
    throw ApiError.notFound('File not found');
  });
  if (doc.message) {
    const message = await ChatMessage.findById(doc.message).select('deletedAt').lean();
    if (!message || message.deletedAt) throw ApiError.notFound('File not found');
  } else if (String(doc.uploadedBy) !== String(actor.id)) {
    throw ApiError.notFound('File not found'); // not sent yet: only who added it can see it
  }
  const { url, expiresAt } = await fileLink(doc.file, { contentType: doc.mime });
  return { id: String(doc._id), url, expiresAt, mime: doc.mime, name: doc.name };
}
