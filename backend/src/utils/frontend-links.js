import { config } from '#config/env.js';

const link = (path, token) => `${config.clientUrl}${path}?token=${encodeURIComponent(token)}`;

/** Links to frontend pages that are sent in emails. Those pages POST the token back to the API. */
export const frontendLinks = {
  resetPassword: (token) => link('/reset-password', token),
  // Same page and token kind as a reset; `welcome` only changes its wording.
  setPassword: (token) => `${link('/reset-password', token)}&welcome=1`,
  signIn: () => `${config.clientUrl}/login`,
  lead: (leadId) => `${config.clientUrl}/leads?lead=${encodeURIComponent(String(leadId))}`,
  notifications: () => `${config.clientUrl}/notifications`,
  page: (path) => `${config.clientUrl}${path}`,
};
