import mongoose from 'mongoose';
import { THEME_IDS } from '#constants/themes.js';
import { toJSONOptions } from '#utils/mongoose.js';
import { hashPassword, verifyPassword } from '#utils/password.js';

const { ObjectId } = mongoose.Schema.Types;

export const USER_STATUSES = Object.freeze({
  ACTIVE: 'active',
  DEACTIVATED: 'deactivated',
});

/** Populate these whenever a user is sent to a client, so it carries role/team/region names. */
export const USER_PUBLIC_POPULATE = [
  { path: 'role', select: 'name slug scope isSystem' },
  { path: 'team', select: 'name' },
  { path: 'otherTeams.team', select: 'name' },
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
    // Teams they are also in, e.g. one person taking two brands' leads (see user-teams.js). `pass` is
    // their turn in that team's rotation, as rotationPass is for the main team (missing = not yet).
    otherTeams: {
      type: [
        new mongoose.Schema(
          { team: { type: ObjectId, ref: 'Team', required: true }, pass: Number },
          { _id: false, id: false },
        ),
      ],
      default: [],
    },
    // Copied from the team when the user has one, so region-scoped queries need a single filter.
    region: { type: ObjectId, ref: 'Region', default: null, index: true },
    isActive: { type: Boolean, default: true },
    // Colour theme they picked (follows them to every device). null = the device's own choice.
    theme: { type: String, enum: [...THEME_IDS, null], default: null },
    // Round robin: whether this person gets their team's automatic leads (off = paused, e.g. on
    // leave), and when they last got one (the person who waited longest goes next).
    inRotation: { type: Boolean, default: true },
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
    // When the welcome guide email was sent (help/welcome.service.js), so it goes once.
    welcomeGuideSentAt: { type: Date, default: null },
    // The first-login tour (finished or skipped), and when they last opened What's new on Help.
    tourDoneAt: { type: Date, default: null },
    whatsNewSeenAt: { type: Date, default: null },
    // Profile photo (profile-photo.service.js): a private file; screens get links from /users/photos.
    photo: {
      type: new mongoose.Schema({ file: String, mime: String, at: Date }, { _id: false }),
      default: null,
    },
  },
  {
    timestamps: true,
    toJSON: toJSONOptions({ hide: ['password', 'tokenVersion', 'photo'] }),
  },
);

userSchema.index({ createdAt: -1 });
userSchema.index({ team: 1, isActive: 1, inRotation: 1, lastAutoAssignedAt: 1 });
userSchema.index({ 'otherTeams.team': 1 });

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
