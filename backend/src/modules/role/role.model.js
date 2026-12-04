import mongoose from 'mongoose';
import { ALL_PERMISSIONS } from '#constants/permissions.js';
import { SCOPES } from '#constants/scopes.js';
import { toJSONOptions } from '#utils/mongoose.js';

/**
 * A role is a named bundle of permissions plus one data scope.
 * Creating a new role is a database entry, not a code change.
 */
const roleSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 50 },
    // Stable identifier, generated from the name when the role is created and never changed.
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true },
    description: { type: String, trim: true, maxlength: 300, default: '' },
    permissions: { type: [{ type: String, enum: ALL_PERMISSIONS }], default: [] },
    scope: { type: String, enum: Object.values(SCOPES), required: true },
    // System roles (Super Admin) can't be edited or deleted through the API.
    isSystem: { type: Boolean, default: false },
  },
  { timestamps: true, toJSON: toJSONOptions() },
);

roleSchema.index({ name: 1 }, { unique: true, collation: { locale: 'en', strength: 2 } });

export const Role = mongoose.model('Role', roleSchema);
