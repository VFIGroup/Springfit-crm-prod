import mongoose from 'mongoose';

/**
 * Something broken in the CRM that Super Admins were told about by email (see system-monitor.js).
 * One document per problem `key`; it's reopened if the same problem comes back.
 */
const systemAlertSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true },
    title: { type: String, required: true },
    detail: { type: String, default: '' },
    open: { type: Boolean, default: true },
    firstSeenAt: { type: Date, required: true },
    lastSeenAt: { type: Date, required: true },
    lastEmailedAt: { type: Date, default: null },
    resolvedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

export const SystemAlert = mongoose.model('SystemAlert', systemAlertSchema);

/** Whether the server stopped cleanly last time (so a crash can be reported on the next start). */
const serverStateSchema = new mongoose.Schema({
  key: { type: String, default: 'server', unique: true },
  running: { type: Boolean, default: false },
  startedAt: { type: Date, default: null },
  stoppedAt: { type: Date, default: null },
});

export const ServerState = mongoose.model('ServerState', serverStateSchema);
