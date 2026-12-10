import mongoose from 'mongoose';
import { toJSONOptions } from '#utils/mongoose.js';
import { hashPassword, verifyPassword } from '#utils/password.js';

const { ObjectId } = mongoose.Schema.Types;

export const USER_STATUSES = Object.freeze({
  ACTIVE: 'active',
  DEACTIVATED: 'deactivated',
});

/** Populate these whenever a user is sent to a client, so it carries role/team/region names. */
export const USER_PUBLIC_POPULATE = [
  { path: 'role', select: 'name slug scope' },
  { path: 'team', select: 'name' },
  { path: 'region', select: 'name' },
];

/**
 * Accounts are created by an admin with a temporary password, which the user must replace
 * the first time they sign in (`mustChangePassword`). There is no self-signup.
 */
const userSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 100 },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true, maxlength: 254 },
    phone: { type: String, trim: true, maxlength: 20 },
    // Job title, e.g. "ASM - Pune" or "Serta Simmons CCE". Display only: access comes from the role.
    title: { type: String, trim: true, maxlength: 100 },
    // Never returned by queries unless explicitly requested with .select('+password').
    password: { type: String, required: true, select: false },
    // True while the user is still on a password someone else chose (new account or admin reset).
    mustChangePassword: { type: Boolean, default: false },
    role: { type: ObjectId, ref: 'Role', required: true, index: true },
    team: { type: ObjectId, ref: 'Team', default: null, index: true },
    // Copied from the team when the user has one, so region-scoped queries need a single filter.
    region: { type: ObjectId, ref: 'Region', default: null, index: true },
    isActive: { type: Boolean, default: true },
    // Round robin: whether this person gets their team's automatic leads (off = paused, e.g. on
    // leave), and when they last got one (the person who waited longest goes next).
    inRotation: { type: Boolean, default: true },
    // Marked absent for one day (midnight IST of that day): no new leads that day, and a manager can
    // move their open leads to teammates. Clears itself the next day.
    absentOn: { type: Date, default: null },
    absentBy: { type: ObjectId, ref: 'User', default: null },
    lastAutoAssignedAt: { type: Date, default: null },
    // Distribution: share of leads in a "weighted" team (2 = twice as many as weight 1).
    distributionWeight: { type: Number, min: 1, max: 5, default: 1 },
    // Fair-turn counter (lowest goes next) and the team it counts for. null = joins at the
    // team's current lowest, so a new or resumed member isn't flooded with leads.
    rotationPass: { type: Number, default: null },
    rotationTeam: { type: ObjectId, ref: 'Team', default: null },
    createdBy: { type: ObjectId, ref: 'User', default: null },
    // Bumped to invalidate every access token issued so far (see utils/jwt.js).
    tokenVersion: { type: Number, default: 0 },
    passwordChangedAt: { type: Date },
    lastLoginAt: { type: Date },
  },
  {
    timestamps: true,
    toJSON: toJSONOptions({ hide: ['password', 'tokenVersion'] }),
  },
);

userSchema.index({ createdAt: -1 });
userSchema.index({ team: 1, isActive: 1, inRotation: 1, lastAutoAssignedAt: 1 });

userSchema.virtual('status').get(function status() {
  return this.isActive ? USER_STATUSES.ACTIVE : USER_STATUSES.DEACTIVATED;
});

// Hash the password whenever it is set or changed. Plain-text passwords never reach the DB.
userSchema.pre('save', async function hashPasswordIfModified() {
  if (!this.isModified('password')) return;
  this.password = await hashPassword(this.password);
  if (!this.isNew) this.passwordChangedAt = new Date();
});

/** Requires the document to have been loaded with .select('+password'). */
userSchema.methods.isPasswordCorrect = function isPasswordCorrect(candidatePassword) {
  return verifyPassword(candidatePassword, this.password);
};

export const User = mongoose.model('User', userSchema);
