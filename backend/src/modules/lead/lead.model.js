import mongoose from 'mongoose';
import {
  CALL_OUTCOMES,
  JUNK_REASONS,
  LEAD_BRAND_KEYS,
  LEAD_LIMITS,
  SALE_LIMITS,
  LEAD_SOURCES,
  LEAD_STATUSES,
  LEAD_TYPE_KEYS,
  LEAD_TYPES,
} from '#constants/leads.js';
import { toJSONOptions } from '#utils/mongoose.js';

const { ObjectId } = mongoose.Schema.Types;

const campaignSchema = new mongoose.Schema(
  {
    id: { type: String, trim: true, maxlength: LEAD_LIMITS.campaignField },
    name: { type: String, trim: true, maxlength: LEAD_LIMITS.campaignField },
    adSetId: { type: String, trim: true, maxlength: LEAD_LIMITS.campaignField },
    adSetName: { type: String, trim: true, maxlength: LEAD_LIMITS.campaignField },
    adId: { type: String, trim: true, maxlength: LEAD_LIMITS.campaignField },
    adName: { type: String, trim: true, maxlength: LEAD_LIMITS.campaignField },
    formId: { type: String, trim: true, maxlength: LEAD_LIMITS.campaignField },
    formName: { type: String, trim: true, maxlength: LEAD_LIMITS.campaignField },
  },
  { _id: false },
);

const formAnswerSchema = new mongoose.Schema(
  {
    question: { type: String, trim: true, maxlength: LEAD_LIMITS.formQuestion },
    answer: { type: String, trim: true, maxlength: LEAD_LIMITS.formAnswer },
  },
  { _id: false },
);

/**
 * A person who enquired about a brand.
 *
 * Contact details are never stored in plain text:
 *   phoneEnc   AES-256-GCM ciphertext of the E.164 number (see utils/field-encryption.js)
 *   phoneHash  keyed HMAC of the E.164 number, for exact search and duplicate detection
 *   phoneMasked "+91 98XXXXXX10", what most roles see
 * The same three exist for email. Never send a lead to a client directly: always use
 * toLeadDTO() in lead.serializer.js, which applies the viewer's phone permissions.
 *
 * Scope: `assignedTo`, `team` and `region` are what scopeFilter() filters on. A lead with none
 * of them is in the central (unassigned) queue, visible only to all-scope roles.
 */
const leadSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: LEAD_LIMITS.name },
    // Lowercased full name and each word of it, for indexed "starts with" search
    // ("sha" finds "Priya Sharma").
    nameKeys: { type: [String], required: true },

    phoneEnc: { type: String, required: true },
    phoneHash: { type: String, required: true },
    phoneMasked: { type: String, required: true },
    emailEnc: { type: String, default: null },
    emailHash: { type: String, default: null },
    emailMasked: { type: String, default: null },

    brand: { type: String, enum: LEAD_BRAND_KEYS, required: true },
    // Retail or Hotel, from the campaign it came from (leadTypeFor). Hotel leads can have their own team.
    leadType: { type: String, enum: LEAD_TYPE_KEYS, default: LEAD_TYPES.RETAIL },
    interest: { type: String, trim: true, maxlength: LEAD_LIMITS.interest, default: '' },
    city: { type: String, trim: true, maxlength: LEAD_LIMITS.city, default: '' },
    pincode: { type: String, trim: true, maxlength: LEAD_LIMITS.pincode, default: '' },
    formAnswers: { type: [formAnswerSchema], default: [] },

    source: { type: String, enum: Object.values(LEAD_SOURCES), required: true },
    // "<source>:<id>" for every enquiry merged into this lead (e.g. "meta:1234" from a Meta
    // leadgen_id). Unique across leads, so a retried webhook is never stored twice.
    sourceRefs: { type: [String], default: undefined },
    campaign: { type: campaignSchema, default: undefined },
    // When the person submitted the enquiry (may be earlier than when we received it). For a
    // History lead that comes back (the person enquired again), the time of that new enquiry.
    receivedAt: { type: Date, required: true },

    assignedTo: { type: ObjectId, ref: 'User', default: null },
    team: { type: ObjectId, ref: 'Team', default: null },
    region: { type: ObjectId, ref: 'Region', default: null },
    assignedAt: { type: Date, default: null },
    assignedBy: { type: ObjectId, ref: 'User', default: null },
    // Automatic distribution couldn't place this waiting lead yet, and why (no_team, no_members,
    // all_at_cap). Lets the live view show reasons without logging the same lead every cycle.
    queuedReason: { type: String, default: null },

    // IVR leads stay on the IVR desk until handed over to sales (see onIvrDesk in constants/leads.js).
    handedOverAt: { type: Date, default: null },
    handedOverBy: { type: ObjectId, ref: 'User', default: null },
    // How it left the desk: given to the person who answered the call, picked up by a salesperson
    // from their team's Missed IVR list, or handed over by the desk.
    ivrHandover: { type: String, enum: ['answered', 'picked_up', 'desk', 'returning', null], default: null },
    // IVR calls from this person (each one is an IvrCall): how many, and the latest one.
    ivrCallCount: { type: Number, default: 0, min: 0 },
    lastIvrCall: {
      type: new mongoose.Schema(
        {
          status: { type: String, default: null },
          at: { type: Date, default: null },
          // Answered by the Bolna AI, and the caller asked for a call back (modules/ai-call).
          byAi: { type: Boolean },
          callback: { type: Boolean },
        },
        { _id: false },
      ),
      default: undefined,
    },

    // The lead flow (see constants/leads.js). Changed with changeStatus()/logCall() in lead.service.js.
    status: { type: String, enum: Object.values(LEAD_STATUSES), default: LEAD_STATUSES.NEW },
    // Derived from status. Only one open lead may exist per phone + brand.
    isOpen: { type: Boolean, default: true },
    statusChangedAt: { type: Date, default: null },
    // When to call back (Follow up / Future). Cleared when the lead moves to another status.
    nextFollowUpAt: { type: Date, default: null },
    // Junk only: why it was closed.
    junkReason: { type: String, enum: [...JUNK_REASONS.map((reason) => reason.key), null], default: null },
    junkNote: { type: String, trim: true, maxlength: LEAD_LIMITS.junkNote, default: null },
    closedAt: { type: Date, default: null },
    closedBy: { type: ObjectId, ref: 'User', default: null },

    // Calls logged on this lead (the flow allows up to MAX_CALL_ATTEMPTS before closing it as Junk).
    callAttempts: { type: Number, default: 0, min: 0 },
    lastCallAt: { type: Date, default: null },
    lastCallOutcome: {
      type: String,
      enum: [...CALL_OUTCOMES.map((outcome) => outcome.key), null],
      default: null,
    },

    // How many times this person enquired (1 = just the first time).
    enquiryCount: { type: Number, default: 1, min: 1 },
    lastEnquiryAt: { type: Date, required: true },
    // Set when this lead was created because an earlier lead for the same person was closed.
    previousLead: { type: ObjectId, ref: 'Lead', default: null },
    // Created while an open lead of the same brand had the same email but another phone number:
    // probably the same person. Cleared when the two are merged (lead-merge.service.js).
    duplicateOf: { type: ObjectId, ref: 'Lead', default: null },
    // The person's other numbers, from leads merged into this one. Matched like the main number.
    altPhones: {
      type: [
        new mongoose.Schema(
          { enc: { type: String, required: true }, hash: { type: String, required: true }, masked: String },
          { _id: false },
        ),
      ],
      default: undefined,
    },
    // When the owner was last told this person enquired again (at most one notice per lead per 12 h).
    reEnquiryNoticeAt: { type: Date, default: null },

    // Imported from before the CRM went live (e.g. Meta's last 90 days). History leads are kept
    // out of the working views, queues and waiting alerts, and only shown in the History view.
    // A lead leaves History when the person enquires again or it is given to a person.
    isHistory: { type: Boolean, default: false },

    // What was sold, when it was marked Sale (lead-sale.service.js): products (from the catalogue
    // or typed), quantity and the price for each, and the total. Cleared if the lead is reopened
    // (the lead's activity keeps the old details). `customer`: the Customer the buyer became.
    sale: {
      type: new mongoose.Schema(
        {
          items: [
            new mongoose.Schema(
              {
                product: { type: ObjectId, ref: 'Product', default: null },
                name: { type: String, trim: true, maxlength: SALE_LIMITS.name, required: true },
                size: { type: String, trim: true, maxlength: SALE_LIMITS.size, default: '' },
                quantity: { type: Number, min: 1, max: SALE_LIMITS.quantity, default: 1 },
                unitPrice: { type: Number, min: 0, max: SALE_LIMITS.price, required: true },
              },
              { _id: false },
            ),
          ],
          total: { type: Number, min: 0, required: true },
          at: { type: Date, required: true },
          by: { type: ObjectId, ref: 'User', default: null },
        },
        { _id: false },
      ),
      default: null,
    },
    customer: { type: ObjectId, ref: 'Customer', default: null },
    // Moved to History by Developer → Fresh start (so Undo can bring exactly these back).
    freshStartMovedAt: { type: Date, default: null },

    createdBy: { type: ObjectId, ref: 'User', default: null },
    lastActivityAt: { type: Date, default: null },

    // WhatsApp chat (modules/whatsapp): when its last message was, and how many customer messages
    // nobody has read yet. Kept on the lead so the WhatsApp inbox lists chats by lead scope.
    whatsappAt: { type: Date, default: null },
    whatsappUnread: { type: Number, default: 0, min: 0 },
  },
  {
    timestamps: true,
    toJSON: toJSONOptions({
      hide: ['phoneEnc', 'phoneHash', 'emailEnc', 'emailHash', 'nameKeys', 'sourceRefs', 'altPhones'],
    }),
  },
);

// Idempotency: the same enquiry from the same source is stored once.
leadSchema.index(
  { sourceRefs: 1 },
  { unique: true, partialFilterExpression: { sourceRefs: { $type: 'string' } } },
);
// A merged-in number finds the lead it was merged into.
leadSchema.index(
  { 'altPhones.hash': 1 },
  { partialFilterExpression: { 'altPhones.hash': { $exists: true } } },
);
leadSchema.index(
  { emailHash: 1, brand: 1, isOpen: 1 },
  { partialFilterExpression: { emailHash: { $type: 'string' } } },
);

// One open lead per person per brand. Also stops two simultaneous webhooks creating twins.
leadSchema.index({ phoneHash: 1, brand: 1 }, { unique: true, partialFilterExpression: { isOpen: true } });
leadSchema.index({ emailHash: 1 });
// The WhatsApp inbox: leads with a chat, latest message first.
leadSchema.index({ whatsappAt: -1 }, { partialFilterExpression: { whatsappAt: { $type: 'date' } } });

// List queries: each scope filter + newest first.
leadSchema.index({ receivedAt: -1, _id: -1 });
// "New leads since…" for the live banner.
leadSchema.index({ createdAt: -1 });
leadSchema.index({ assignedTo: 1, receivedAt: -1 });
leadSchema.index({ team: 1, receivedAt: -1 });
leadSchema.index({ region: 1, receivedAt: -1 });
leadSchema.index({ status: 1, receivedAt: -1 });
leadSchema.index({ leadType: 1, receivedAt: -1 });
leadSchema.index({ lastEnquiryAt: -1 });
// Automatic distribution: waiting leads, oldest enquiry first.
leadSchema.index({ assignedTo: 1, isOpen: 1, lastEnquiryAt: 1 });
leadSchema.index({ nameKeys: 1 });
leadSchema.index({ isHistory: 1, receivedAt: -1 });
// Follow-ups due, for each person and overall.
leadSchema.index({ assignedTo: 1, nextFollowUpAt: 1 });
leadSchema.index({ nextFollowUpAt: 1 });
// IVR desk: its lists, and calls waiting for someone on the desk.
// The IVR desk's lists and rotation, and leads whose call history is still to be rebuilt.
leadSchema.index({ source: 1, handedOverAt: 1, isOpen: 1, assignedTo: 1, lastEnquiryAt: -1 });
leadSchema.index({ ivrCallCount: 1, source: 1 });
// My customers: sales, newest first.
leadSchema.index({ status: 1, 'sale.at': -1 });
// WhatsApp → Audience (modules/audience/audience.sync.js): every lead of a person (open or closed),
// and the leads changed since the last sync.
leadSchema.index({ phoneHash: 1 });
leadSchema.index({ updatedAt: 1, _id: 1 });

export const Lead = mongoose.model('Lead', leadSchema);
