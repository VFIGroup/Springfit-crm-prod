/**
 * Developer → Fresh start: how many leads it sets aside, starting it, and undoing it.
 * The rules themselves are in fresh-start.js.
 */
import { PERMISSIONS } from '#constants/permissions.js';
import { AUDIT_ACTIONS } from '#modules/audit/audit-log.model.js';
import { recordAudit } from '#modules/audit/audit.service.js';
import { publishAll } from '#modules/notification/notification.bus.js';
import { isOnline } from '#modules/notification/presence.js';
import { User } from '#modules/user/user.model.js';
import { hasPermission } from '#utils/access-control.js';
import { ApiError } from '#utils/api-error.js';
import { LeadSettings, freshCondition, refreshFreshStart } from './fresh-start.js';
import { Lead } from './lead.model.js';

const SETTINGS_KEY = 'leads';

/** Leads that sales staff don't see when the fresh start is `since`: counts, never names. */
async function setAsideCounts(since) {
  const old = { isHistory: false, $nor: [freshCondition(since)] };
  const [total, open, waiting, history, people] = await Promise.all([
    Lead.countDocuments(old),
    Lead.countDocuments({ ...old, isOpen: true }),
    Lead.countDocuments({ ...old, isOpen: true, assignedTo: null }),
    Lead.countDocuments({ isHistory: true }),
    Lead.distinct('assignedTo', { ...old, isOpen: true, assignedTo: { $ne: null } }),
  ]);
  return { total, open, waiting, withOwner: open - waiting, owners: people.length, history };
}

async function staffOnline() {
  const people = await User.find({ isActive: true }).select('_id').lean();
  return { active: people.length, online: people.filter((person) => isOnline(person._id)).length };
}

/**
 * The page's numbers. Before it is started: what it would set aside if started now. After: when,
 * by whom, and what is set aside now (fewer as old customers come back).
 */
export async function freshStartStatus() {
  const settings = await LeadSettings.findOne({ key: SETTINGS_KEY }).populate('freshStartBy', 'name').lean();
  const since = settings?.freshStartAt ?? null;
  return {
    startedAt: since,
    startedBy: settings?.freshStartBy
      ? { id: String(settings.freshStartBy._id), name: settings.freshStartBy.name }
      : null,
    setAsideAtStart: since ? settings.freshStartHidden : null,
    setAside: await setAsideCounts(since ?? new Date()),
    // So the Developer can press it when the team is in the CRM.
    staff: await staffOnline(),
  };
}

export async function startFreshStart(actor, requestInfo, { sendWelcome = false } = {}) {
  const now = new Date();
  const counts = await setAsideCounts(now);
  const before = await LeadSettings.findOne({ key: SETTINGS_KEY }).select('freshStartAt').lean();
  await LeadSettings.updateOne(
    { key: SETTINGS_KEY },
    { $set: { freshStartAt: now, freshStartBy: actor.id, freshStartHidden: counts.total } },
    { upsert: true },
  );
  await refreshFreshStart();
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.LEAD_FRESH_START,
    target: { type: 'lead_settings' },
    changes: {
      freshStartAt: { from: before?.freshStartAt ?? null, to: now },
      leadsSetAside: { from: null, to: counts.total },
    },
    requestInfo,
  });
  // Everyone's open screens reload their leads now, not on their next click.
  publishAll({ type: 'leads_reset' });
  // "Also send everyone the welcome email" (people who haven't had it yet).
  let welcome = null;
  if (sendWelcome && hasPermission(actor, PERMISSIONS.WELCOME_SEND)) {
    const { startWelcomeSend } = await import('#modules/help/welcome.service.js');
    welcome = await startWelcomeSend(actor).catch((error) => ({ error: error.message }));
  }
  return { ...(await freshStartStatus()), welcome };
}

/** Shows every lead to everyone again (nothing was changed on the leads, so nothing is lost). */
export async function undoFreshStart(actor, requestInfo) {
  const before = await LeadSettings.findOne({ key: SETTINGS_KEY }).select('freshStartAt').lean();
  if (!before?.freshStartAt)
    throw ApiError.conflict('The fresh start is not on.', { code: 'FRESH_START_OFF' });
  await LeadSettings.updateOne(
    { key: SETTINGS_KEY },
    { $set: { freshStartAt: null, freshStartBy: null, freshStartHidden: 0 } },
  );
  await refreshFreshStart();
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.LEAD_FRESH_START,
    target: { type: 'lead_settings' },
    changes: { freshStartAt: { from: before.freshStartAt, to: null } },
    requestInfo,
  });
  publishAll({ type: 'leads_reset' });
  return freshStartStatus();
}
