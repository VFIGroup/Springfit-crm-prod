/**
 * Prints each brand's WhatsApp sending profile from the configuration, before a restart, so a
 * mistake is seen before it stops a brand's sending:
 *
 *   node --env-file=.env scripts/whatsapp-sending-profiles.js
 *
 * Reads the configuration only: no database, no call to Meta, and never a token or secret.
 * Exits with 1 when a brand that should send has a problem. See docs/whatsapp.md → "Sending profiles".
 */
import { globalIssues, sendingProfiles } from '#modules/whatsapp/sending-profile.js';

const mask = (id) => (id ? `••••${String(id).slice(-4)}` : '-');
let broken = 0;
for (const profile of sendingProfiles()) {
  const status = profile.mode === 'disabled' ? 'disabled' : profile.valid ? 'ok' : 'NOT SENDING';
  if (profile.mode !== 'disabled' && !profile.valid) broken += 1;
  console.log(
    [
      profile.brand.padEnd(10),
      profile.mode.padEnd(12),
      status.padEnd(12),
      `number ${mask(profile.phoneNumberId)}`,
      `account ${profile.messagingAccountId ?? '-'}`,
      `templates ${profile.templateAccountId ?? profile.templateSource ?? '-'}`,
      `credentials ${profile.credentialSource ?? '-'}`,
    ].join('  '),
  );
  for (const problem of profile.problems) console.log(`    problem: ${problem.message}`);
  for (const warning of profile.warnings) console.log(`    warning: ${warning.message}`);
}
const { problems, warnings } = globalIssues();
for (const problem of problems) console.log(`problem: ${problem.message}`);
for (const warning of warnings) console.log(`warning: ${warning.message}`);
process.exitCode = broken > 0 || problems.length > 0 ? 1 : 0;
