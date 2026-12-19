/**
 * Dealers from a brand's store list (the Google Business Profile sheets). Counts first; nothing is
 * saved unless --apply is given. See docs/field-visits.md ("Updating dealers from the store lists").
 *
 *   npm run dealer-sheets -- --brand serta --file serta-rows.json [--report report.csv]
 *   npm run dealer-sheets -- --brand serta --file serta-rows.json --decisions answers.json --apply
 *   npm run dealer-sheets -- --brand serta --file serta-rows.json --resolve-checks --apply
 *   npm run dealer-sheets -- --retire-missing [--apply]     (after all brands: unlisted shops -> inactive)
 *
 * --file       the sheet's rows as JSON: [{ code, name, googleName, category, address, city, state,
 *              pincode, phone, colour }], colour "red" (inactive), "green" (exclusive) or anything.
 * --decisions  answers for rows marked "check": { "<sheet row>": "D-0042" | "new" | "skip" }
 * --resolve-checks  decide the "check" rows by itself: link a same-city name that is close (0.8+),
 *              otherwise add the row as a new shop
 * --retire-missing   shops on none of the lists become Inactive (never deleted), with a note
 * --report     also write the plan, row by row, to this CSV file
 *
 * Keep the files outside the project folder: they hold dealer phone numbers.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { retireMissing, SHEET_BRANDS, syncSheet } from '#modules/visit/dealer-sheet-sync.js';
import { fail, withDatabase } from './cli.js';
import { heading, info, ok } from './inbound-tools.js';

const USAGE =
  'npm run dealer-sheets -- --brand <springfit|serta|simmons> --file rows.json [--decisions answers.json] [--report report.csv] [--apply]';
const { values: flags } = parseArgs({
  options: {
    brand: { type: 'string' },
    file: { type: 'string' },
    decisions: { type: 'string' },
    report: { type: 'string' },
    'resolve-checks': { type: 'boolean', default: false },
    'retire-missing': { type: 'boolean', default: false },
    apply: { type: 'boolean', default: false },
  },
});

const csvCell = (value) => `"${String(value ?? '').replace(/"/g, '""')}"`;

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    fail(`Could not read ${path}: ${error.message}`);
    return null;
  }
}

function writeReport(path, plan) {
  const lines = [
    ['Sheet row', 'What', 'Shop', 'City', 'CRM dealer', 'Changes', 'Note', 'Possible dealers']
      .map(csvCell)
      .join(','),
  ];
  for (const item of plan.items) {
    lines.push(
      [
        item.line,
        item.action,
        item.name,
        item.city,
        item.dealerCode ? `${item.dealerCode} ${item.dealerName}` : '',
        (item.changes ?? [])
          .map(
            (change) =>
              `${change.field}: ${Array.isArray(change.to) ? JSON.stringify(change.to) : change.to}`,
          )
          .join(' | '),
        item.note ?? '',
        (item.candidates ?? [])
          .map((candidate) => `${candidate.code} ${candidate.name} (${candidate.city}) ${candidate.score}`)
          .join(' | '),
      ]
        .map(csvCell)
        .join(','),
    );
  }
  writeFileSync(path, `${lines.join('\n')}\n`);
}

async function main() {
  if (flags['retire-missing']) {
    await withDatabase(async () => {
      const result = await retireMissing({ apply: flags.apply });
      heading(`${result.count} shops are on none of the lists`);
      for (const dealer of result.dealers.slice(0, 15))
        info(`${dealer.code}  ${dealer.name} (${dealer.city})`);
      if (result.count > 15) info(`… and ${result.count - 15} more`);
      if (result.applied) ok('Made inactive.');
      else info('Nothing was saved. Add --apply to make them inactive.');
    });
    return;
  }
  if (!SHEET_BRANDS.includes(flags.brand) || !flags.file) return fail(`Usage: ${USAGE}`);
  const rows = readJson(flags.file);
  const decisions = flags.decisions ? readJson(flags.decisions) : {};
  if (!Array.isArray(rows) || decisions === null) return fail('--file must be a JSON list of rows');
  await withDatabase(async () => {
    const plan = await syncSheet({
      brand: flags.brand,
      rows,
      decisions,
      resolveChecks: flags['resolve-checks'],
      apply: flags.apply,
    });
    heading(`${flags.brand}: ${rows.length} rows`);
    for (const [key, value] of Object.entries(plan.summary)) info(`${key}: ${value}`);
    if (flags.report) {
      writeReport(flags.report, plan);
      info(`Report written to ${flags.report}`);
    }
    if (plan.applied) ok('Saved.');
    else info('Nothing was saved. Add --apply to save.');
  });
}

await main();
