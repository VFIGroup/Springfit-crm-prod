import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

/**
 * One customer file being imported. The app sends the rows in chunks; each chunk adds to the
 * totals and moves `nextRow` on, so an import that stopped half-way can carry on from there.
 */
const customerImportSchema = new mongoose.Schema(
  {
    createdBy: { type: ObjectId, ref: 'User', required: true },
    fileName: { type: String, trim: true, maxlength: 200, default: '' },
    totalRows: { type: Number, default: 0 },
    nextRow: { type: Number, default: 0 }, // rows before this one have been applied
    totals: {
      customersCreated: { type: Number, default: 0 },
      customersMatched: { type: Number, default: 0 },
      warrantiesCreated: { type: Number, default: 0 },
      warrantiesExisting: { type: Number, default: 0 },
      errors: { type: Number, default: 0 },
    },
    finishedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

customerImportSchema.index({ createdBy: 1, createdAt: -1 });

export const CustomerImport = mongoose.model('CustomerImport', customerImportSchema);
