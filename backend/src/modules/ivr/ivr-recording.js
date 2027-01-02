/**
 * Call recordings. MyOperator keeps the audio; each call stores only its recording's file name.
 *
 * Playing a recording asks MyOperator for a short-lived link (with the Calling API token of the
 * brand's account) and streams the audio through the CRM. So the token and the link never reach
 * the browser, and only people who can open the lead can listen (checked by the caller with
 * findLeadInScope, the same rule as the call history).
 *
 * Never logs tokens, links or file names.
 */
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { aiRecordingUrl } from '#modules/ai-call/ai-call.service.js';
import { config } from '#config/env.js';
import { logger } from '#config/logger.js';
import { ApiError } from '#utils/api-error.js';
import { IvrCall } from './ivr-call.model.js';
import { OutboundCall } from './outbound-call.model.js';

export const RECORDING_LINK_API = 'https://developers.myoperator.co/recordings/link';
const LINK_TIMEOUT_MS = 15_000;
const AUDIO_START_TIMEOUT_MS = 20_000;

const tokensFor = (brand) => config.myOperator.apiTokens.get(brand) ?? [];

/** Whether this brand's recordings can be played (a Calling API token is configured). */
export const canPlayRecordings = (brand) => tokensFor(brand).length > 0;

/** Whether a stored call has a recording someone can play. */
export const hasPlayableRecording = (call) => Boolean(call?.recordingFile) && canPlayRecordings(call.brand);

const unavailable = () =>
  new ApiError(502, "Couldn't get the recording. Try again in a minute.", {
    code: 'RECORDING_UNAVAILABLE',
  });

/**
 * A short-lived https link to the recording. A brand with two MyOperator accounts has two tokens:
 * the account that doesn't have the file answers "no voice file found", so each is tried in turn.
 */
export async function recordingLink(brand, file) {
  const tokens = tokensFor(brand);
  if (!tokens.length) {
    throw new ApiError(503, "Call recordings aren't connected for this brand yet.", {
      code: 'RECORDINGS_NOT_CONFIGURED',
    });
  }
  let failed = false;
  for (const token of tokens) {
    const url = new URL(RECORDING_LINK_API);
    url.search = new URLSearchParams({ token, file }).toString();
    let body;
    let status;
    try {
      const response = await fetch(url, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(LINK_TIMEOUT_MS),
      });
      status = response.status;
      body = await response.json().catch(() => null);
    } catch (error) {
      logger.warn({ brand, reason: error.name }, 'MyOperator recording link: request failed');
      failed = true;
      continue;
    }
    if (body?.status === 'success' && typeof body.url === 'string' && body.url.startsWith('https://')) {
      return body.url;
    }
    if (body?.code === 404 || /no voice file/i.test(String(body?.message ?? ''))) continue; // another account's
    logger.warn(
      { brand, status, code: body?.code, message: String(body?.message ?? '').slice(0, 120) },
      'MyOperator recording link refused',
    );
    failed = true;
  }
  if (failed) throw unavailable();
  throw ApiError.notFound('MyOperator no longer has a recording for this call.', {
    code: 'RECORDING_NOT_FOUND',
  });
}

/** Streams the audio at `url` to the response. */
async function streamAudio(res, url, headers = {}) {
  const controller = new AbortController();
  const startTimer = setTimeout(() => controller.abort(), AUDIO_START_TIMEOUT_MS);
  const stop = () => controller.abort();
  res.once('close', stop);
  let upstream;
  try {
    upstream = await fetch(url, { signal: controller.signal, headers });
  } catch (error) {
    res.off('close', stop);
    logger.warn({ reason: error.name }, 'Call recording: download failed');
    throw unavailable();
  } finally {
    clearTimeout(startTimer);
  }
  if (!upstream.ok || !upstream.body) {
    res.off('close', stop);
    logger.warn({ status: upstream.status }, 'Call recording: download refused');
    throw unavailable();
  }

  const type = upstream.headers.get('content-type') ?? '';
  res.status(200);
  res.set({
    'Content-Type': type.startsWith('audio/') ? type : 'audio/mpeg',
    'Content-Disposition': 'inline',
    'Cache-Control': 'private, no-store',
  });
  const length = upstream.headers.get('content-length');
  if (length && /^\d+$/.test(length)) res.set('Content-Length', length);
  try {
    await pipeline(Readable.fromWeb(upstream.body), res);
  } catch (error) {
    // The listener closed the player, or the download broke halfway: nothing more to send.
    if (!res.headersSent) throw error;
    res.destroy();
  } finally {
    res.off('close', stop);
  }
}

/** A call with the Bolna AI. Our key goes only to Bolna itself, never to another address. */
async function streamAiRecording(res, lead, callId) {
  const url = await aiRecordingUrl(lead._id, callId);
  if (url === undefined) throw ApiError.notFound('Call not found');
  if (!url) throw ApiError.notFound('This call has no recording.', { code: 'NO_RECORDING' });
  const ours = new URL(url).origin === new URL(config.bolna.apiUrl).origin;
  await streamAudio(res, url, ours ? { Authorization: `Bearer ${config.bolna.apiKey}` } : {});
}

/**
 * Plays one call's recording (a call into the IVR, or one made from the CRM). `lead` was already
 * checked to be one the person can open.
 */
export async function streamCallRecording(res, lead, callId) {
  const find = (Model) => Model.findOne({ _id: callId, lead: lead._id }).select('brand recordingFile').lean();
  const call = (await find(IvrCall)) ?? (await find(OutboundCall));
  if (!call) return streamAiRecording(res, lead, callId);
  if (!call.recordingFile) throw ApiError.notFound('This call has no recording.', { code: 'NO_RECORDING' });
  await streamAudio(res, await recordingLink(call.brand, call.recordingFile));
}

/**
 * For the desk list: each lead's latest call, if it has a recording that can be played.
 * Returns Map leadId -> callId.
 */
export async function latestRecordings(leadIds) {
  if (!leadIds.length) return new Map();
  const rows = await IvrCall.aggregate([
    { $match: { lead: { $in: leadIds } } },
    { $sort: { lead: 1, startedAt: -1, _id: -1 } },
    {
      $group: {
        _id: '$lead',
        call: { $first: '$_id' },
        brand: { $first: '$brand' },
        file: { $first: '$recordingFile' },
      },
    },
  ]);
  return new Map(
    rows
      .filter((row) => hasPlayableRecording({ brand: row.brand, recordingFile: row.file }))
      .map((row) => [String(row._id), String(row.call)]),
  );
}
