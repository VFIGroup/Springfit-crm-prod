/**
 * WhatsApp Cloud API calls (Meta's Graph API, with the WhatsApp System User token).
 * Reuses the Graph client of the lead ads integration (meta.graph.js): same app, same secret,
 * same throttling and error type.
 */
import { config } from '#config/env.js';
import {
  graphGet,
  graphList,
  graphPostForm,
  graphPostJson,
  MetaGraphError,
} from '#modules/integration/meta/meta.graph.js';

// Kept files: photos, voice notes, short videos and documents. Bigger ones stay at WhatsApp.
export const MAX_MEDIA_BYTES = 25 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 60_000;

/**
 * The token for one of our numbers: its brand's own (WHATSAPP_BRAND_TOKENS, for accounts in
 * another business portfolio), else the main WHATSAPP_ACCESS_TOKEN. Used for receiving (files)
 * and the legacy template lookup only: sends use their sending context (send-status.js), which
 * never falls back.
 */
export function tokenForNumber(phoneNumberId) {
  const brand = config.whatsapp.numberBrands.get(String(phoneNumberId));
  return (brand && config.whatsapp.brandTokens.get(brand)) || config.whatsapp.accessToken;
}

/**
 * Token and app secret for one of our numbers, for receiving (see tokenForNumber): brands on their
 * own portfolio's app use that app's secret for appsecret_proof, others the main app's.
 */
export function credentialsFor(phoneNumberId) {
  const brand = config.whatsapp.numberBrands.get(String(phoneNumberId));
  return {
    token: tokenForNumber(phoneNumberId),
    appSecret: (brand && config.whatsapp.brandAppSecrets.get(brand)) || config.meta.appSecret,
  };
}

/** E.164 ("+919876543210") as WhatsApp wants it ("919876543210"). */
const waNumber = (e164) => String(e164).replace(/^\+/, '');

/** The parts of a sending context (send-status.js sendingContext) a call needs. */
const auth = (context) => ({ token: context.token, appSecret: context.appSecret });

/**
 * Sends one message. `message` is the type-specific part ({ type: 'text', text: {…} }, …).
 * `context` is the send's sending context: its brand's credentials and, in independent mode, the
 * Messaging account to bill (messaging_account_id, in the body; Meta's documented place).
 * @returns {Promise<string>} WhatsApp's message id (wamid)
 */
export async function sendMessage(context, toE164, message) {
  const result = await graphPostJson(
    `${context.phoneNumberId}/messages`,
    {
      messaging_product: 'whatsapp',
      ...(context.messagingAccountId && { messaging_account_id: context.messagingAccountId }),
      recipient_type: 'individual',
      to: waNumber(toE164),
      ...message,
    },
    auth(context),
  );
  const id = result.messages?.[0]?.id;
  if (!id) throw new MetaGraphError('WhatsApp did not return a message id', { status: 502 });
  return id;
}

/** Blue ticks for the customer: we've read their message. */
export function markMessageRead(context, waMessageId) {
  return graphPostJson(
    `${context.phoneNumberId}/messages`,
    {
      messaging_product: 'whatsapp',
      ...(context.messagingAccountId && { messaging_account_id: context.messagingAccountId }),
      status: 'read',
      message_id: waMessageId,
    },
    auth(context),
  );
}

/** Uploads a file to send. @returns {Promise<string>} the media id */
// Never with messaging_account_id: Meta's upload takes only file, type and messaging_product.
export async function uploadMedia(context, buffer, { mimeType, filename }) {
  const form = new FormData();
  form.append('messaging_product', 'whatsapp');
  form.append('type', mimeType);
  form.append('file', new Blob([buffer], { type: mimeType }), filename);
  const result = await graphPostForm(`${context.phoneNumberId}/media`, form, auth(context));
  if (!result.id) throw new MetaGraphError('WhatsApp did not return a media id', { status: 502 });
  return result.id;
}

export class MediaTooLargeError extends Error {
  constructor(size) {
    super(`The file is ${Math.round(size / 1024 / 1024)} MB, more than the CRM keeps`);
    this.name = 'MediaTooLargeError';
    this.size = size;
  }
}

/**
 * Downloads a received file. WhatsApp gives a link that works for 5 minutes and only with the
 * token, so files are fetched as soon as they arrive.
 * @returns {Promise<{ buffer: Buffer, mimeType: string, size: number }>}
 */
export async function downloadMedia(waMediaId, phoneNumberId) {
  const { token, appSecret } = credentialsFor(phoneNumberId);
  const info = await graphGet(waMediaId, { token, appSecret });
  const size = Number(info.file_size) || 0;
  if (size > MAX_MEDIA_BYTES) throw new MediaTooLargeError(size);
  const url = new URL(info.url);
  // The token only ever goes to Meta.
  if (url.protocol !== 'https:' || !/(^|\.)(fbsbx|facebook|whatsapp)\.(com|net)$/.test(url.hostname)) {
    throw new MetaGraphError(`Unexpected media link host ${url.hostname}`, { status: 502 });
  }
  let response;
  try {
    response = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    });
  } catch (error) {
    throw new MetaGraphError(`Could not download the file (${error.message})`, { cause: error });
  }
  if (!response.ok) {
    throw new MetaGraphError(`WhatsApp answered HTTP ${response.status} for the file`, {
      status: response.status,
    });
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length > MAX_MEDIA_BYTES) throw new MediaTooLargeError(buffer.length);
  return {
    buffer,
    mimeType: String(info.mime_type ?? 'application/octet-stream').split(';')[0],
    size: buffer.length,
  };
}

/** The phone number ids in a WhatsApp Business Account. */
export async function fetchAccountNumbers(wabaId, { token = config.whatsapp.accessToken, appSecret } = {}) {
  const ids = [];
  for await (const number of graphList(`${wabaId}/phone_numbers`, {
    token,
    appSecret,
    params: { fields: 'id', limit: 100 },
  })) {
    ids.push(String(number.id));
  }
  return ids;
}

/** Every message template of a WhatsApp Business Account (any status). */
export async function fetchTemplates(wabaId, { token = config.whatsapp.accessToken, appSecret } = {}) {
  const templates = [];
  for await (const template of graphList(`${wabaId}/message_templates`, {
    token,
    appSecret,
    params: { fields: 'name,language,status,category,components', limit: 100 },
  })) {
    templates.push(template);
  }
  return templates;
}
