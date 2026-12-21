/**
 * Puts shops with no map location on the map from their PIN code (or locality), as a rough spot that
 * the first check-in replaces. Counts first; nothing is looked up or saved unless --apply is given.
 * See docs/field-visits.md ("Shops placed from their address").
 *
 *   npm run dealer-locations                  how many shops would be placed
 *   npm run dealer-locations -- --apply       place them (about one shop a second)
 *   npm run dealer-locations -- --apply --limit 20
 */
import { parseArgs } from 'node:util';
import { placeFromAddress } from '#modules/visit/dealer-locations.js';
import { fail, withDatabase } from './cli.js';

const { values: flags } = parseArgs({
  options: {
    apply: { type: 'boolean', default: false },
    limit: { type: 'string' },
  },
});

const limit = flags.limit === undefined ? Number.POSITIVE_INFINITY : Number(flags.limit);
if (!(limit > 0)) {
  fail('--limit must be a number above 0');
} else {
  await withDatabase(async () => {
    try {
      const summary = await placeFromAddress({
        apply: flags.apply,
        limit,
        log: ({ placed, shops }) => {
          if (placed % 25 === 0) console.log(`  placed ${placed} of ${shops}…`);
        },
      });
      if (!flags.apply) {
        console.log(
          `\n${summary.shops} shops have no map location and a PIN code. Run with --apply to place them.\n`,
        );
        return;
      }
      console.log(`\n✔ Placed ${summary.placed} of ${summary.shops} shops on the map (rough spots).`);
      console.log(`  By locality: ${summary.byLocality}. By PIN code area: ${summary.byPincode}.`);
      console.log(`  Look-ups: ${summary.requests}.`);
      if (summary.notFound.length > 0) {
        console.log(`  PIN code not found (still not on the map): ${summary.notFound.join(', ')}`);
      }
      console.log('');
    } catch (error) {
      fail(error.message);
    }
  });
}
