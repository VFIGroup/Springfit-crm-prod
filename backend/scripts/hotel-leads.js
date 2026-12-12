/**
 * One-off setup for hotel leads, run once after deploying lead types (2026-12-12).
 *
 *   npm run hotel-leads -- --team "Springfit Hotel"            shows what it would do
 *   npm run hotel-leads -- --team "Springfit Hotel" --apply    does it
 *
 * 1. The team takes its brand's hotel leads (lead type Hotel, auto-assign on).
 * 2. Leads from hotel campaigns are marked Hotel (History ones too: they stay in History).
 * 3. Older waiting hotel leads of that brand (from before distribution's start date, which
 *    distribution never takes), unassigned or in another team's queue, go to the team's queue,
 *    to be handed out from there.
 * 4. Hotel leads of that brand that are with someone outside the team and nobody has called yet
 *    move to the team by round robin. Leads someone has started working stay with them.
 *
 * Waiting hotel leads from the start date on are taken by distribution on its next run.
 * Changes are recorded in the audit log (and lead timelines) as made by the first Super Admin.
 */
import { parseArgs } from 'node:util';
import { HOTEL_NAME_PATTERN, LEAD_STATUSES, LEAD_TYPES, notOnIvrDesk } from '#constants/leads.js';
import { AUDIT_ACTIONS } from '#modules/audit/audit-log.model.js';
import { diffChanges, recordAudit } from '#modules/audit/audit.service.js';
import { getSettings } from '#modules/distribution/distribution.service.js';
import { permissionsFor } from '#modules/ivr/ivr-desk.js';
import { LEAD_ACTIVITY_TYPES, LeadActivity } from '#modules/lead/lead-activity.model.js';
import { Lead } from '#modules/lead/lead.model.js';
import { assignLeads } from '#modules/lead/lead.service.js';
import { loadTeamPool } from '#modules/lead/round-robin.service.js';
import { Team } from '#modules/org/team.model.js';
import { getCachedRole } from '#modules/role/role.cache.js';
import { SUPER_ADMIN_SLUG } from '#modules/role/role.defaults.js';
import { Role } from '#modules/role/role.model.js';
import { User } from '#modules/user/user.model.js';
import { fail, withDatabase } from './cli.js';

const USAGE = 'npm run hotel-leads -- --team "Springfit Hotel" [--apply]';
const REQUEST_INFO = { ip: null, userAgent: 'scripts/hotel-leads.js' };

const fromHotelCampaign = {
  $or: [
    { 'campaign.name': HOTEL_NAME_PATTERN },
    { 'campaign.adSetName': HOTEL_NAME_PATTERN },
    { 'campaign.formName': HOTEL_NAME_PATTERN },
  ],
};

/** The same user object a signed-in request gets (see middlewares/authenticate.js). */
async function superAdminActor() {
  const role = await Role.findOne({ slug: SUPER_ADMIN_SLUG }).select('_id').lean();
  const user = role
    ? await User.findOne({ role: role._id, isActive: true })
        .sort({ createdAt: 1 })
        .select('name role team region')
        .lean()
    : null;
  if (!user) return null;
  const cached = await getCachedRole(user.role);
  return {
    id: String(user._id),
    name: user.name,
    roleId: cached.id,
    scope: cached.scope,
    permissions: await permissionsFor(user, cached.permissions),
    teamId: user.team ? String(user.team) : null,
    regionId: user.region ? String(user.region) : null,
  };
}

async function main() {
  const { values } = parseArgs({ options: { team: { type: 'string' }, apply: { type: 'boolean' } } });
  if (!values.team) return fail(`Name the hotel team.\n\nUsage: ${USAGE}`);
  const apply = Boolean(values.apply);

  const team = await Team.findOne({ name: values.team }).collation({ locale: 'en', strength: 2 });
  if (!team) return fail(`No team called "${values.team}".`);
  if (!team.brand || !team.isActive) return fail(`"${team.name}" needs a brand and must be active.`);
  const actor = await superAdminActor();
  if (!actor) return fail('No active Super Admin to record the changes as.');
  const settings = await getSettings();
  const startFrom = settings.startFrom ?? null;

  const brand = team.brand;
  const toTag = { ...fromHotelCampaign, leadType: { $ne: LEAD_TYPES.HOTEL } };
  const hotelOfBrand = { $or: [{ leadType: LEAD_TYPES.HOTEL }, fromHotelCampaign], brand };
  // Waiting (no owner, no team or another team's queue) and too old for distribution (see eligibleFilter).
  const olderWaiting = {
    $and: [
      hotelOfBrand,
      { isOpen: true, isHistory: false, assignedTo: null, team: { $ne: team._id } },
      notOnIvrDesk(),
      ...(startFrom
        ? [
            { lastEnquiryAt: { $lt: startFrom } },
            { $or: [{ handedOverAt: null }, { handedOverAt: { $lt: startFrom } }] },
          ]
        : []),
    ],
  };
  const untouchedElsewhere = {
    ...hotelOfBrand,
    isOpen: true,
    isHistory: false,
    assignedTo: { $ne: null },
    team: { $ne: team._id },
    status: LEAD_STATUSES.NEW,
    callAttempts: 0,
  };

  const pool = await loadTeamPool(team, { dryRun: true });
  const [tagCount, olderCount, moveIds] = await Promise.all([
    Lead.countDocuments(toTag),
    Lead.countDocuments(olderWaiting),
    Lead.distinct('_id', untouchedElsewhere),
  ]);

  console.log(
    `\n${apply ? 'Applying' : 'Dry run'}: hotel leads for "${team.name}" (${brand}), as ${actor.name}\n`,
  );
  console.log(
    `  Team now:       lead type ${team.leadType ?? 'retail'}, auto-assign ${team.autoAssign ? 'on' : 'off'}`,
  );
  console.log(`  In rotation:    ${pool.size} people`);
  console.log(`  1. Team         -> takes ${brand} hotel leads, auto-assign on`);
  console.log(`  2. Mark Hotel   ${tagCount} leads from hotel campaigns (all brands)`);
  console.log(`  3. Team queue   ${olderCount} older waiting ${brand} hotel leads`);
  console.log(
    `  4. Round robin  ${moveIds.length} uncalled ${brand} hotel leads now with other teams' people\n`,
  );
  if (!apply) {
    console.log('  Nothing changed. Add --apply to do it.\n');
    return;
  }

  // 1. The team (unless already done). Distribution (on the server) uses it from its next run.
  const before = { leadType: team.leadType ?? LEAD_TYPES.RETAIL, autoAssign: Boolean(team.autoAssign) };
  const changes = diffChanges(before, { leadType: LEAD_TYPES.HOTEL, autoAssign: true });
  if (Object.keys(changes).length > 0) {
    team.set({ leadType: LEAD_TYPES.HOTEL, autoAssign: true });
    await team.save();
    await recordAudit({
      actor,
      action: AUDIT_ACTIONS.TEAM_UPDATE,
      target: { type: 'team', id: team._id },
      changes,
      requestInfo: REQUEST_INFO,
    });
  }

  // 2. Lead types.
  const tagged = await Lead.updateMany(toTag, { $set: { leadType: LEAD_TYPES.HOTEL } });

  // 3. Older waiting ones to the team's queue (the same as "Assign to team" when nobody's free).
  const older = await Lead.find(olderWaiting).select('_id team').populate('team', 'name').lean();
  const now = new Date();
  const queued = await Lead.updateMany(
    { _id: { $in: older.map((lead) => lead._id) }, assignedTo: null, team: { $ne: team._id } },
    {
      $set: {
        team: team._id,
        region: team.region ?? null,
        assignedAt: now,
        assignedBy: actor.id,
        lastActivityAt: now,
      },
    },
  );
  if (older.length > 0) {
    await LeadActivity.insertMany(
      older.map((lead) => ({
        lead: lead._id,
        type: LEAD_ACTIVITY_TYPES.ASSIGNED,
        actor: actor.id,
        data: {
          from: { user: null, team: lead.team ? { id: String(lead.team._id), name: lead.team.name } : null },
          to: { user: null, team: { id: String(team._id), name: team.name } },
        },
      })),
    );
    await recordAudit({
      actor,
      action: AUDIT_ACTIONS.LEAD_BULK_ASSIGN,
      target: { type: 'lead' },
      changes: {
        assigned: queued.modifiedCount,
        toTeamQueue: queued.modifiedCount,
        to: [{ team: String(team._id) }],
      },
      requestInfo: REQUEST_INFO,
    });
  }

  // 4. Uncalled ones with other teams' people: round robin in the team (notifies who gets them).
  const moved =
    moveIds.length > 0
      ? await assignLeads(actor, { leadIds: moveIds, teamId: team._id }, REQUEST_INFO)
      : null;

  console.log(
    `  Done: team ${Object.keys(changes).length > 0 ? 'switched' : 'already set'}, ${tagged.modifiedCount} marked Hotel, ${queued.modifiedCount} to the team queue,`,
  );
  console.log(
    `        ${moved?.assigned ?? 0} moved (${moved ? moved.assigned - moved.toTeamQueue : 0} to people, ${moved?.toTeamQueue ?? 0} to the queue).\n`,
  );
}

await withDatabase(main);
