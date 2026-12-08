/**
 * Shared pieces of the lead source tools (npm run meta / npm run google): output helpers, and
 * "status" and "retry" for one source's inbound lead queue.
 */
import { INBOUND_LEAD_STATUSES as STATUS, InboundLead } from '#modules/integration/inbound-lead.model.js';
import { drainInboundLeads } from '#modules/integration/inbound-lead.worker.js';

export const ok = (text) => console.log(`  ✔ ${text}`);
export const bad = (text) => console.log(`  ✖ ${text}`);
export const info = (text) => console.log(`    ${text}`);
export const heading = (text) => console.log(`\n${text}`);
/** Long ids (Google's are 224 characters) shortened for display. */
const shortId = (id) => (id.length > 24 ? `${id.slice(0, 10)}…${id.slice(-10)}` : id);

export const formatDate = (date) => (date ? new Date(date).toLocaleString() : '-');

/** What has come in from a source, what is stuck (and why), and the latest processed. */
export async function printInboundStatus(source, label) {
  const counts = await InboundLead.aggregate([
    { $match: { source } },
    { $group: { _id: '$status', count: { $sum: 1 } } },
  ]);
  const byStatus = Object.fromEntries(counts.map(({ _id, count }) => [_id, count]));
  heading(`${label} leads received (last 90 days, plus anything still stuck)`);
  for (const status of Object.values(STATUS)) info(`${status.padEnd(11)} ${byStatus[status] ?? 0}`);

  const stuck = await InboundLead.find({
    source,
    status: { $in: [STATUS.PENDING, STATUS.FAILED] },
    error: { $ne: null },
  })
    .sort({ updatedAt: -1 })
    .limit(15)
    .lean();
  if (stuck.length > 0) {
    heading('Waiting or failed');
    for (const item of stuck) {
      const when = item.status === STATUS.PENDING ? `next try ${formatDate(item.nextAttemptAt)}` : 'gave up';
      bad(`Lead ${shortId(item.externalId)}: ${item.status}, ${item.attempts} attempt(s), ${when}`);
      info(`${item.error.code}: ${item.error.message}`);
    }
  }

  const recent = await InboundLead.find({ source, status: { $in: [STATUS.DONE, STATUS.IGNORED] } })
    .sort({ processedAt: -1 })
    .limit(5)
    .lean();
  if (recent.length > 0) {
    heading('Latest processed');
    for (const item of recent) {
      ok(
        `Lead ${shortId(item.externalId)}: ${item.outcome ?? item.status} (${formatDate(item.processedAt)})`,
      );
      if (item.note) info(item.note);
    }
  }
  console.log();
}

/** Queues a source's waiting and failed leads again, processes them now, and shows the status. */
export async function retryInbound(source, label) {
  const { modifiedCount } = await InboundLead.updateMany(
    { source, status: { $in: [STATUS.PENDING, STATUS.FAILED] } },
    { $set: { status: STATUS.PENDING, nextAttemptAt: new Date(), attempts: 0 } },
  );
  heading(`${modifiedCount} lead(s) queued again. Processing…`);
  await drainInboundLeads();
  await printInboundStatus(source, label);
}
