/**
 * The automation engine: every few seconds it recovers anything a crash left behind, observes what
 * happened in the CRM (automation.observers.js) and runs due journeys (automation.runner.js).
 *
 * With WHATSAPP_AUTOMATIONS_MODE=off (the default) it does nothing at all: nothing is observed,
 * enrolled or sent. Journeys and cursors are in the database, so a restart carries on where it
 * stopped; leases keep two servers (or the Mac's dev server on a shared database) from running the
 * same journey or observer at once.
 */
import crypto from 'node:crypto';
import { logger } from '#config/logger.js';
import { inBackground } from '#utils/background-work.js';
import { observeAll, sweepInactiveLeads, sweepWinBack } from './automation.observers.js';
import { claimDue, executeRun, recoverStale } from './automation.runner.js';
import { loadAutomationSettings, serverMode } from './automation.settings.js';

export const WORKER_ID = `${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
const TICK_MS = 5_000;
const OBSERVE_MS = 15_000;
const SWEEP_MS = 10 * 60_000;
const RECOVER_MS = 60_000;

let timer = null;
let busy = false;
let stopping = false;
let lastObserve = 0;
let lastSweep = 0;
let lastRecover = 0;

/** One round (exported for tests and the sandbox). */
export async function tick({ now = new Date(), force = false } = {}) {
  if (serverMode() === 'off') return { skipped: 'off' };
  const settings = await loadAutomationSettings();
  const result = {};
  if (force || now - lastRecover >= RECOVER_MS) {
    lastRecover = now.getTime();
    result.recovered = await recoverStale(now);
  }
  if (force || now - lastObserve >= OBSERVE_MS) {
    lastObserve = now.getTime();
    result.observed = await observeAll({ settings, owner: WORKER_ID, now });
  }
  if (force || now - lastSweep >= SWEEP_MS) {
    lastSweep = now.getTime();
    result.swept = await sweepInactiveLeads({ settings, now }).catch((error) => {
      logger.error({ err: error }, 'Automation inactive-lead sweep failed');
      return null;
    });
    result.wonBack = await sweepWinBack({ settings, now }).catch((error) => {
      logger.error({ err: error }, 'Automation win-back sweep failed');
      return null;
    });
  }
  let ran = 0;
  for (let round = 0; round < 8 && !stopping; round += 1) {
    const runs = await claimDue(WORKER_ID, { limit: 25, now: new Date() });
    if (runs.length === 0) break;
    for (const run of runs) {
      if (stopping) break; // the rest wait for their lease to run out, like after a crash
      try {
        await executeRun(run, { settings, owner: WORKER_ID, now: new Date() });
      } catch (error) {
        // Left "running": its lease runs out and it is picked up again (every send is claimed).
        logger.error({ err: error, runId: String(run._id) }, 'Automation journey failed to run');
      }
      ran += 1;
    }
  }
  result.ran = ran;
  return result;
}

export function startAutomationEngine() {
  if (timer) return;
  stopping = false;
  if (serverMode() === 'off') {
    logger.info('WhatsApp automations are off (WHATSAPP_AUTOMATIONS_MODE=off)');
  }
  timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      await inBackground(tick());
    } catch (error) {
      logger.error({ err: error }, 'Automation engine round failed');
    } finally {
      busy = false;
    }
  }, TICK_MS);
  timer.unref?.();
}

/** No new round; the one in progress ends after the current journey (see background-work.js). */
export function stopAutomationEngine() {
  stopping = true;
  if (timer) clearInterval(timer);
  timer = null;
}

/** For tests: forget when things last ran. */
export function resetEngineClock() {
  lastObserve = 0;
  lastSweep = 0;
  lastRecover = 0;
}
