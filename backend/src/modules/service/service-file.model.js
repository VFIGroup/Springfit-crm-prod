import mongoose from 'mongoose';
import { SERVICE_FILE_KINDS } from '#constants/service.js';

const { ObjectId } = mongoose.Schema.Types;

/**
 * A photo or PDF uploaded for customer service: a product photo, an invoice, a signed document.
 * The bytes are in file storage (services/file-storage.js); this record says who may see them.
 * Until it is attached to a ticket, claim or warranty only the uploader can open it; after that,
 * whoever can see that record can (service-file.service.js).
 */
const serviceFileSchema = new mongoose.Schema(
  {
    uploadedBy: { type: ObjectId, ref: 'User', required: true },
    kind: { type: String, enum: SERVICE_FILE_KINDS, default: 'photo' },
    // Shown in lists ("invoice.pdf"); never used as a path.
    name: { type: String, trim: true, maxlength: 120, default: '' },
    file: { type: String, required: true }, // storage key
    bytes: { type: Number, required: true },
    mime: { type: String, required: true },
    attachedTo: {
      type: { type: String, default: null }, // 'customer' | 'warranty' | 'ticket' | 'claim'
      id: { type: ObjectId, default: null },
    },
    attachedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

serviceFileSchema.index({ 'attachedTo.type': 1, 'attachedTo.id': 1 });

export const ServiceFile = mongoose.model('ServiceFile', serviceFileSchema);
