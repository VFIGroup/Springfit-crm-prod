import mongoose from 'mongoose';
import { CUSTOMER_SOURCE_KEYS, SERVICE_BRAND_KEYS } from '#constants/service.js';

const { ObjectId } = mongoose.Schema.Types;

/**
 * Someone who bought from us. Contact details are stored like a lead's (utils/contact.js):
 * encrypted, a blind-index hash for exact lookups and a masked copy for display. The address
 * line is only encrypted; city, state and pincode stay plain for filters and reports.
 *
 * One customer per phone number (phoneHash is unique), so a call from a known number always
 * finds the same person, and their leads can be found by the same hash.
 */
const customerSchema = new mongoose.Schema(
  {
    code: { type: String, required: true, unique: true },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    nameKeys: { type: [String], default: [] },

    phoneEnc: { type: String, required: true },
    phoneHash: { type: String, required: true, unique: true },
    phoneMasked: { type: String, required: true },
    altPhoneEnc: { type: String, default: null },
    altPhoneHash: { type: String, default: null },
    altPhoneMasked: { type: String, default: null },
    emailEnc: { type: String, default: null },
    emailHash: { type: String, default: null },
    emailMasked: { type: String, default: null },
    addressEnc: { type: String, default: null },

    city: { type: String, trim: true, maxlength: 80, default: '' },
    state: { type: String, trim: true, maxlength: 80, default: '' },
    pincode: { type: String, trim: true, maxlength: 10, default: '' },
    brands: { type: [{ type: String, enum: SERVICE_BRAND_KEYS }], default: [] },

    // Service emails (ticket logged, ticket closed, claim decided). Off once they unsubscribe.
    emailUpdates: { type: Boolean, default: true },
    emailOptOutAt: { type: Date, default: null },

    source: { type: String, enum: CUSTOMER_SOURCE_KEYS, default: 'manual' },
    lead: { type: ObjectId, ref: 'Lead', default: null },
    importBatch: { type: ObjectId, ref: 'CustomerImport', default: null },
    notes: { type: String, trim: true, maxlength: 1000, default: '' },
    createdBy: { type: ObjectId, ref: 'User', default: null },
    lastActivityAt: { type: Date, default: Date.now },
  },
  { timestamps: true },
);

customerSchema.index({ altPhoneHash: 1 }, { partialFilterExpression: { altPhoneHash: { $type: 'string' } } });
customerSchema.index({ emailHash: 1 }, { partialFilterExpression: { emailHash: { $type: 'string' } } });
customerSchema.index({ nameKeys: 1 });
customerSchema.index({ lastActivityAt: -1 });
customerSchema.index({ city: 1 });
customerSchema.index({ brands: 1, lastActivityAt: -1 });
// WhatsApp → Audience sync: customers changed since the last sync.
customerSchema.index({ updatedAt: 1, _id: 1 });

export const Customer = mongoose.model('Customer', customerSchema);
