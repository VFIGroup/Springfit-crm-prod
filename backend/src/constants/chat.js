/** Staff messages (Messages tab): limits and vocabulary shared by the API and its tests. */

export const CONVERSATION_TYPES = Object.freeze({ DIRECT: 'direct', GROUP: 'group' });
export const MEMBER_ROLES = Object.freeze({ MEMBER: 'member', ADMIN: 'admin' });
export const MESSAGE_KINDS = Object.freeze({ TEXT: 'text', SYSTEM: 'system' });

/** Characters in one message. (A byte budget for the JSON body is set in app.js.) */
export const MAX_MESSAGE_CHARS = 3000;
export const MAX_GROUP_NAME_CHARS = 60;
export const MAX_GROUP_MEMBERS = 100;
export const MIN_GROUP_OTHERS = 2;
/** Files on one message. */
export const MAX_FILES_PER_MESSAGE = 5;
/** A person can edit their own message for this long. */
export const EDIT_WINDOW_MS = 24 * 60 * 60 * 1000;
/** Different emoji on one message. */
export const MAX_REACTION_KINDS = 20;
/** Photos and PDFs sent in chat (the browser shrinks photos first). */
export const MAX_CHAT_FILE_BYTES = 4 * 1024 * 1024;
/** Longest text the writing helper takes. */
export const MAX_REWRITE_CHARS = 2000;
export const PAGE_SIZE = 30;
