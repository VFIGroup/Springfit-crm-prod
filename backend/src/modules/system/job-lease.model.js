import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';

/**
 * One holder at a time, across processes, for background jobs that repeat (for once-a-day jobs see
 * daily-job.model.js). A second server on the same database skips its turn while the first works.
 * A holder that dies stops renewing, so its lease runs out by itself.
 */
const jobLeaseSchema = new mongoose.Schema({
  key: { type: String, required: true, unique: true },
  owner: { type: String, default: null },
  until: { type: Date, required: true },
});

export const JobLease = mongoose.model('JobLease', jobLeaseSchema);

const LEASE_MS = 90_000;

/** Runs `fn` while holding the lease on `key`. Returns { ran: false } when somebody else has it. */
export async function withJobLease(key, fn, { leaseMs = LEASE_MS } = {}) {
  await JobLease.init(); // the unique index is what makes the claim safe
  const owner = randomUUID();
  const until = () => new Date(Date.now() + leaseMs);
  try {
    await JobLease.updateOne(
      { key, until: { $lte: new Date() } },
      { $set: { owner, until: until() } },
      { upsert: true },
    );
  } catch (error) {
    if (error?.code === 11000) return { ran: false }; // held by another process
    throw error;
  }
  const renew = setInterval(() => {
    JobLease.updateOne({ key, owner }, { $set: { until: until() } }).catch(() => {});
  }, leaseMs / 3);
  renew.unref();
  try {
    return { ran: true, result: await fn() };
  } finally {
    clearInterval(renew);
    await JobLease.updateOne({ key, owner }, { $set: { owner: null, until: new Date(0) } }).catch(() => {});
  }
}
