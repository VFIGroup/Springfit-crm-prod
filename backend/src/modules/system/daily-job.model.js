import mongoose from 'mongoose';

/**
 * The last day (IST, "YYYY-MM-DD") a once-a-day job ran, so a restart or a second server never
 * runs it twice on the same day. One document per job `key`.
 */
const dailyJobSchema = new mongoose.Schema({
  key: { type: String, required: true, unique: true },
  day: { type: String, required: true },
  ranAt: { type: Date, required: true },
});

export const DailyJob = mongoose.model('DailyJob', dailyJobSchema);

/** Claims today's run of `key`. True for the first caller of the day, false for any later one. */
export async function claimDailyJob(key, day, now = new Date()) {
  await DailyJob.init(); // the unique index is what makes the claim safe
  try {
    const result = await DailyJob.updateOne(
      { key, day: { $ne: day } },
      { $set: { day, ranAt: now } },
      { upsert: true },
    );
    return result.modifiedCount + result.upsertedCount > 0;
  } catch (error) {
    if (error?.code === 11000) return false; // already ran today
    throw error;
  }
}
