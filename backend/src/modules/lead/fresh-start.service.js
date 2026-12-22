/**
 * Developer → Fresh start: a clean start for the CRM. Pressing it moves every lead into History
 * (out of every working list, queue and the dashboard; still in the History view), and from then on
 * sales staff only see leads that are fresh (fresh-start.js). An old lead comes back by itself when
 * the customer enquires again or someone gives it to a person. Undo brings back every lead it moved.
 */
import { PERMISSIONS } from '#constants/permissions.js';
import { AUDIT_ACTIONS } from '#modules/audit/audit-log.model.js';
import { recordAudit } from '#modules/audit/audit.service.js';
import { publishAll } from '#modules/notification/notification.bus.js';
import { Notification } from '#modules/notification/notification.model.js';
import { isOnline } from '#modules/notification/presence.js';
import { User } from '#modules/user/user.model.js';
import { hasPermission } from '#utils/access-control.js';
import { ApiError } from '#utils/api-error.js';
import { LeadSettings, refreshFreshStart } from './fresh-start.js';
import { Lead } from './lead.model.js';

const SETTINGS_KEY = 'leads';

const WORKING = { isHistory: { $ne: true } };

/** Before pressing it: what would move to History now. Counts, never names. */
async function previewCounts() {
  const [total, open, waiting, history, people] = await Promise.all([
    Lead.countDocuments(WORKING),
    Lead.countDocuments({ ...WORKING, isOpen: true }),
    Lead.countDocuments({ ...WORKING, isOpen: true, assignedTo: null }),
    Lead.countDocuments({ isHistory: true }),
    Lead.distinct('assignedTo', { ...WORKING, isOpen: true, assignedTo: { $ne: null } }),
  ]);
  return { total, open, waiting, withOwner: open - waiting, owners: people.length, history };
}

/** After pressing it: how many it moved, and how many have come back since. */
async function movedCounts() {
  const moved = { freshStartMovedAt: { $ne: null } };
  const [total, stillInHistory] = await Promise.all([
    Lead.countDocuments(moved),
    Lead.countDocuments({ ...moved, isHistory: true }),
  ]);
  return { total, stillInHistory, back: total - stillInHistory };
}

async function staffOnline() {
  const people = await User.find({ isActive: true }).select('_id').lean();
  return { active: people.length, online: people.filter((person) => isOnline(person._id)).length };
}

/**
 * The page's numbers. Before it is started: what would move to History if started now. After: when,
 * by whom, how many it moved, and how many have come back since.
 */
export async function freshStartStatus() {
  const settings = await LeadSettings.findOne({ key: SETTINGS_KEY }).populate('freshStartBy', 'name').lean();
  const since = settings?.freshStartAt ?? null;
  return {
    startedAt: since,
    startedBy: settings?.freshStartBy
      ? { id: String(settings.freshStartBy._id), name: settings.freshStartBy.name }
      : null,
    movedAtStart: since ? settings.freshStartHidden : null,
    preview: since ? null : await previewCounts(),
    moved: since ? await movedCounts() : null,
    // So the Developer can press it when the team is in the CRM.
    staff: await staffOnline(),
  };
}

export async function startFreshStart(actor, requestInfo, { sendWelcome = false } = {}) {
  const now = new Date();
  const before = await LeadSettings.findOne({ key: SETTINGS_KEY }).select('freshStartAt').lean();
  // Every lead there is now goes to History (not ones arriving this very moment).
  const moved = await Lead.updateMany(
    { ...WORKING, createdAt: { $lte: now } },
    { $set: { isHistory: true, freshStartMovedAt: now, whatsappUnread: 0 } },
  );
  // A clean start for the bell and the WhatsApp badge too: older notifications count as read.
  await Notification.updateMany({ readAt: null, createdAt: { $lte: now } }, { $set: { readAt: now } });
  await LeadSettings.updateOne(
    { key: SETTINGS_KEY },
    { $set: { freshStartAt: now, freshStartBy: actor.id, freshStartHidden: moved.modifiedCount } },
    { upsert: true },
  );
  await refreshFreshStart();
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.LEAD_FRESH_START,
    target: { type: 'lead_settings' },
    changes: {
      freshStartAt: { from: before?.freshStartAt ?? null, to: now },
      leadsMovedToHistory: { from: null, to: moved.modifiedCount },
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

/**
 * Brings back every lead the fresh start moved to History (those still there), and shows every lead
 * to everyone again. Leads that were History imports before stay in History.
 */
export async function undoFreshStart(actor, requestInfo) {
  const before = await LeadSettings.findOne({ key: SETTINGS_KEY }).select('freshStartAt').lean();
  if (!before?.freshStartAt)
    throw ApiError.conflict('The fresh start is not on.', { code: 'FRESH_START_OFF' });
  const restored = await Lead.updateMany(
    { freshStartMovedAt: { $ne: null }, isHistory: true },
    { $set: { isHistory: false } },
  );
  await Lead.updateMany({ freshStartMovedAt: { $ne: null } }, { $set: { freshStartMovedAt: null } });
  await LeadSettings.updateOne(
    { key: SETTINGS_KEY },
    { $set: { freshStartAt: null, freshStartBy: null, freshStartHidden: 0 } },
  );
  await refreshFreshStart();
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.LEAD_FRESH_START,
    target: { type: 'lead_settings' },
    changes: {
      freshStartAt: { from: before.freshStartAt, to: null },
      leadsBackFromHistory: { from: null, to: restored.modifiedCount },
    },
    requestInfo,
  });
  publishAll({ type: 'leads_reset' });
  return freshStartStatus();
}
