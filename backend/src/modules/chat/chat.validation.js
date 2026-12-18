import { z } from 'zod';
import {
  MAX_FILES_PER_MESSAGE,
  MAX_GROUP_MEMBERS,
  MAX_GROUP_NAME_CHARS,
  MAX_MESSAGE_CHARS,
  MAX_REWRITE_CHARS,
  PAGE_SIZE,
  REWRITE_MODE_KEYS,
} from '#constants/chat.js';
import { idParams, objectId, requiredString } from '#utils/validation.js';

const text = (label, max) =>
  requiredString(label).trim().max(max, `${label} is too long (${max} characters at most)`);

// One emoji: a picture character with optional skin tone, joiners and variation selectors.
const EMOJI =
  /^(?:\p{Extended_Pictographic}|\p{Regional_Indicator}{2}|[0-9#*]\uFE0F?\u20E3)(?:[\u{1F3FB}-\u{1F3FF}]|\uFE0F|\u200D\p{Extended_Pictographic})*$/u;
const emoji = requiredString('Emoji').regex(EMOJI, 'That is not an emoji').max(32);

const groupName = text('Group name', MAX_GROUP_NAME_CHARS).min(1, 'Group name is required');
const userIds = z.array(objectId('Person')).min(1).max(MAX_GROUP_MEMBERS);

export const peopleSchema = {
  query: z.object({
    q: z.string().trim().max(60).default(''),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  }),
};
export const conversationIdSchema = { params: idParams('Chat') };
export const openDirectSchema = { body: z.object({ userId: objectId('Person') }) };
export const createGroupSchema = { body: z.object({ name: groupName, memberIds: userIds }) };
export const renameGroupSchema = { params: idParams('Chat'), body: z.object({ name: groupName }) };
export const preferencesSchema = {
  params: idParams('Chat'),
  body: z
    .object({ pinned: z.boolean().optional(), muted: z.boolean().optional() })
    .refine((body) => Object.keys(body).length > 0, 'Nothing to change'),
};
export const addMembersSchema = { params: idParams('Chat'), body: z.object({ userIds }) };
export const memberParams = z.object({ id: objectId('Chat'), userId: objectId('Person') });
export const removeMemberSchema = { params: memberParams };
export const memberAdminSchema = { params: memberParams, body: z.object({ admin: z.boolean() }) };

export const listMessagesSchema = {
  params: idParams('Chat'),
  query: z.object({
    before: objectId('Message').optional(),
    limit: z.coerce.number().int().min(1).max(60).default(PAGE_SIZE),
  }),
};
export const sendMessageSchema = {
  params: idParams('Chat'),
  body: z.object({
    text: text('Message', MAX_MESSAGE_CHARS).default(''),
    replyTo: objectId('Reply').nullish(),
    fileIds: z.array(objectId('File')).max(MAX_FILES_PER_MESSAGE).default([]),
    clientId: z.string().trim().min(8).max(64).optional(),
  }),
};
export const editMessageSchema = {
  params: idParams('Message'),
  body: z.object({ text: text('Message', MAX_MESSAGE_CHARS) }),
};
export const messageIdSchema = { params: idParams('Message') };
export const reactionSchema = { params: idParams('Message'), body: z.object({ emoji }) };
export const uploadFileSchema = {
  params: idParams('Chat'),
  query: z.object({ name: z.string().trim().max(200).default('') }),
};
export const fileIdSchema = { params: idParams('File') };

export const rewriteSchema = {
  body: z.object({
    // Not trimmed here: the service does it and says "write something first" for an empty one.
    text: requiredString('Message').max(
      MAX_REWRITE_CHARS + 200,
      `Message is too long (${MAX_REWRITE_CHARS} characters at most)`,
    ),
    mode: z.enum(REWRITE_MODE_KEYS, { error: 'Choose a style' }).default('improve'),
  }),
};
