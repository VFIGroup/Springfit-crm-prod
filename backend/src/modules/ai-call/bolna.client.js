/**
 * Bolna's API (https://www.bolna.ai/docs/api-reference), as far as the CRM uses it. Never logs
 * numbers, names, transcripts or the key.
 */
import { config } from '#config/env.js';
import { logger } from '#config/logger.js';

const TIMEOUT_MS = 15_000;

export class BolnaError extends Error {
  constructor(message, { status = null } = {}) {
    super(message);
    this.name = 'BolnaError';
    this.status = status;
  }
}

/** Only ids go into a path, so nothing received from outside can change which page we ask for. */
export const isExecutionId = (value) => typeof value === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(value);

async function send(path, { method = 'GET', body } = {}) {
  if (!config.bolna.apiKey) throw new BolnaError('Bolna is not set up on this server');
  return fetch(`${config.bolna.apiUrl}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${config.bolna.apiKey}`,
      Accept: 'application/json',
      ...(body && { 'Content-Type': 'application/json' }),
    },
    ...(body && { body: JSON.stringify(body) }),
    redirect: 'error', // the key must never follow a redirect to another site
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
}

async function read(path) {
  let response;
  try {
    response = await send(path);
  } catch (error) {
    if (error instanceof BolnaError) throw error;
    throw new BolnaError(`Bolna didn't answer (${error.name})`);
  }
  const body = await response.json().catch(() => null);
  if (!response.ok || !body)
    throw new BolnaError(`Bolna answered ${response.status}`, { status: response.status });
  return body;
}

/** One call with everything known about it. */
export async function getExecution(id) {
  if (!isExecutionId(id)) throw new BolnaError('Not a Bolna call id', { status: 400 });
  return read(`/executions/${id}`);
}

/** Ids of an agent's calls made between two times (at most 7 days apart, 50 calls). */
export async function listExecutions(agentId, { from, to }) {
  const query = new URLSearchParams({ from: from.toISOString(), to: to.toISOString(), page_size: '50' });
  const body = await read(`/v2/agent/${agentId}/executions?${query}`);
  return Array.isArray(body.data) ? body.data : [];
}

/** What is left in the wallet, in US dollars, or null if Bolna doesn't say. */
export async function getWallet() {
  const { wallet } = await read('/user/me');
  return Number.isFinite(wallet) ? wallet : null;
}

/**
 * Asks Bolna to call someone. Never retried: Bolna has no protection against the same request
 * twice, so after a lost answer a second try could ring the customer again. Returns
 * { executionId } / { refused: reason } / { unconfirmed: true } (it may or may not be calling).
 */
export async function placeBolnaCall({ agentId, to, from, data }) {
  let response;
  try {
    response = await send('/call', {
      method: 'POST',
      body: { agent_id: agentId, recipient_phone_number: to, from_phone_number: from, user_data: data },
    });
  } catch (error) {
    if (error instanceof BolnaError) return { refused: error.message };
    logger.warn({ reason: error.name }, 'Bolna call request: no answer');
    return { unconfirmed: true };
  }
  const body = await response.json().catch(() => null);
  if (response.ok && isExecutionId(body?.execution_id)) return { executionId: body.execution_id };
  logger.warn({ status: response.status }, 'Bolna call request: not accepted');
  if (response.ok || response.status >= 500 || response.status === 408) return { unconfirmed: true };
  // Bolna's message can repeat the number, so only the status is kept.
  return { refused: `Bolna answered ${response.status}` };
}

/** Takes a call out of Bolna's queue. Calls already ringing can't be stopped. */
export async function stopBolnaCall(id) {
  if (!isExecutionId(id)) return false;
  try {
    return (await send(`/call/${id}/stop`, { method: 'POST' })).ok;
  } catch {
    return false;
  }
}
