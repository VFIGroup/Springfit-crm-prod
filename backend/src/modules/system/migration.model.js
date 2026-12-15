import mongoose from 'mongoose';

/**
 * Changes to data that must happen once ever (not once a day, see daily-job.model.js), such as
 * giving existing roles a new permission. One document per change `key`, written when it starts.
 */
const migrationSchema = new mongoose.Schema({
  key: { type: String, required: true, unique: true },
  ranAt: { type: Date, required: true },
});

export const Migration = mongoose.model('Migration', migrationSchema);

/**
 * Runs `fn` the first time `key` is seen and never again, even after restarts or on a second
 * server. If `fn` fails, the claim is dropped so the next start tries again (so `fn` must be
 * safe to repeat). Returns true when it ran.
 */
export async function runOnce(key, fn) {
  await Migration.init(); // the unique index is what makes the claim safe
  try {
    await Migration.create({ key, ranAt: new Date() });
  } catch (error) {
    if (error?.code === 11000) return false; // already ran (or another server is running it)
    throw error;
  }
  try {
    await fn();
    return true;
  } catch (error) {
    await Migration.deleteOne({ key });
    throw error;
  }
}
