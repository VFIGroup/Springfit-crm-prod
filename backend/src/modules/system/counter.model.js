import mongoose from 'mongoose';

/**
 * Named number sequences for human-readable codes (dealers D-0042, customers C-000001, …).
 * The model keeps its first name, VisitCounter, so the dealer sequence carries on where it was.
 */
const counterSchema = new mongoose.Schema({ _id: String, seq: { type: Number, default: 0 } });
const Counter = mongoose.models.VisitCounter ?? mongoose.model('VisitCounter', counterSchema);

/** Next number in a named sequence ("dealer" -> 1, 2, 3…). With `count`, reserves that many. */
export async function nextSequence(name, count = 1) {
  const doc = await Counter.findOneAndUpdate(
    { _id: name },
    { $inc: { seq: count } },
    { upsert: true, returnDocument: 'after' },
  ).lean();
  return doc.seq - count + 1;
}

/** formatCode('C', 42) -> "C-000042" */
export const formatCode = (prefix, number, width = 6) => `${prefix}-${String(number).padStart(width, '0')}`;
