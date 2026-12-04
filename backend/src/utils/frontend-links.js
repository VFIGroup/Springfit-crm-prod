import { config } from '#config/env.js';

const link = (path, token) => `${config.clientUrl}${path}?token=${encodeURIComponent(token)}`;

/** Links to frontend pages that are sent in emails. Those pages POST the token back to the API. */
export const frontendLinks = {
  resetPassword: (token) => link('/reset-password', token),
};
