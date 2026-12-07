/**
 * Fills a DEVELOPMENT database with realistic sample leads, so the Leads screen can be built and
 * tried before the Meta / Google integrations are connected. Every lead goes through ingestLead(),
 * so encryption, masking and duplicate merging work exactly as they will for real leads.
 *
 *   npm run seed-leads                 # 200 leads
 *   npm run seed-leads -- --count 1000
 *
 * Refuses to run in production. All names and numbers are made up.
 */
import { z } from 'zod';
import { config } from '#config/env.js';
import { PERMISSIONS } from '#constants/permissions.js';
import { LEAD_BRANDS } from '#constants/leads.js';
import { ingestLead } from '#modules/lead/lead-intake.service.js';
import { Team } from '#modules/org/team.model.js';
import { Role } from '#modules/role/role.model.js';
import { ensureDefaultRoles } from '#modules/role/role.service.js';
import { User } from '#modules/user/user.model.js';
import { fail, readArgs, withDatabase } from './cli.js';

const args = readArgs(
  z.object({ count: z.coerce.number().int().min(1).max(5000).default(200) }),
  'npm run seed-leads -- --count 200',
);

const FIRST = [
  'Priya',
  'Aman',
  'Neha',
  'Vikram',
  'Farah',
  'Deepak',
  'Rohit',
  'Sneha',
  'Imran',
  'Kavya',
  'Manish',
  'Ananya',
  'Rahul',
  'Pooja',
  'Arjun',
  'Meera',
  'Karan',
  'Ishita',
  'Sahil',
  'Divya',
  'Nikhil',
  'Tanvi',
  'Harsh',
  'Ritu',
  'Varun',
  'Simran',
  'Aditya',
  'Nisha',
  'Gaurav',
  'Swati',
];
const LAST = [
  'Sharma',
  'Gupta',
  'Joshi',
  'Rao',
  'Khan',
  'Yadav',
  'Verma',
  'Kapoor',
  'Ali',
  'Nair',
  'Tiwari',
  'Mehta',
  'Singh',
  'Iyer',
  'Pillai',
  'Bansal',
  'Malhotra',
  'Chopra',
  'Reddy',
  'Das',
];
const CITIES = [
  ['Noida', '201301'],
  ['Gurugram', '122001'],
  ['Delhi', '110017'],
  ['Ghaziabad', '201001'],
  ['Faridabad', '121001'],
  ['Mumbai', '400053'],
  ['Pune', '411014'],
  ['Bengaluru', '560034'],
  ['Hyderabad', '500081'],
  ['Chennai', '600040'],
  ['Jaipur', '302017'],
  ['Lucknow', '226010'],
];
const INTERESTS = [
  'Queen, orthopedic',
  'King, pocket spring',
  'Single, coir',
  'Hybrid mattress',
  'Store visit',
  'Pillows and protector',
  'Double, memory foam',
  'Price callback',
  'EMI options',
  'Kids mattress',
];
const SIZES = ['Single', 'Double', 'Queen', 'King'];
const BUDGETS = ['Under ₹15,000', '₹15,000–25,000', '₹25,000–40,000', 'Above ₹40,000'];

const CAMPAIGNS = {
  meta: ['Diwali Sale', 'Sleep Better Week', 'New Year Upgrade', 'Back Pain Relief'],
  google: ['Search – Mattress Near Me', 'Search – Orthopedic Mattress', 'PMax – Bedding'],
  website: ['Store locator form', 'Product page enquiry', 'Contact us'],
};

const pick = (list) => list[Math.floor(Math.random() * list.length)];
const chance = (p) => Math.random() < p;

/** A random, valid-looking Indian mobile number. */
const randomPhone = () =>
  `+91 ${pick(['98', '99', '97', '96', '95', '93', '91', '88', '87', '81', '78', '70'])}${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;

/** Mostly recent: half within 2 days, the rest spread over 30 days. */
function randomReceivedAt() {
  const maxHours = chance(0.5) ? 48 : 30 * 24;
  return new Date(Date.now() - Math.random() * maxHours * 3600 * 1000);
}

function randomSource() {
  const roll = Math.random();
  if (roll < 0.5) return 'meta';
  if (roll < 0.83) return 'google';
  if (roll < 0.95) return 'website';
  return 'ivr';
}

function enquiry(seq, phone) {
  const name = `${pick(FIRST)} ${pick(LAST)}`;
  const [city, pincode] = pick(CITIES);
  const source = randomSource();
  const brand = pick(LEAD_BRANDS).key;
  const input = {
    name,
    phone,
    brand,
    city,
    pincode,
    interest: pick(INTERESTS),
    source,
    sourceRef: `seed-${Date.now()}-${seq}`,
    receivedAt: randomReceivedAt(),
  };
  if (chance(0.45)) input.email = `${name.toLowerCase().replace(/\s+/g, '.')}${seq}@example.com`;

  if (source !== 'ivr') {
    const campaign = pick(CAMPAIGNS[source]);
    input.campaign = {
      id: `cmp-${campaign.length}`,
      name: campaign,
      adSetName: source === 'website' ? undefined : `${city} · 25–45`,
      adName: source === 'meta' ? `${pick(['Carousel', 'Video', 'Single image'])} – ${brand}` : undefined,
      formName: source === 'google' ? 'Lead form extension' : 'Mattress enquiry',
    };
    input.formAnswers = [
      { question: 'Preferred size', answer: pick(SIZES) },
      { question: 'Budget', answer: pick(BUDGETS) },
    ];
  }
  return input;
}

if (args) {
  if (config.isProduction) {
    fail('seed-leads only runs in development. It would fill a real database with fake leads.');
  } else {
    await withDatabase(async () => {
      await ensureDefaultRoles();
      const leadRoles = await Role.find({
        permissions: PERMISSIONS.LEAD_VIEW,
        slug: { $ne: 'super-admin' },
      }).select('_id');
      const [people, teams] = await Promise.all([
        User.find({ isActive: true, role: { $in: leadRoles.map((role) => role._id) }, team: { $ne: null } })
          .select('team region')
          .lean(),
        Team.find({ isActive: true }).select('region').lean(),
      ]);

      const outcomes = { created: 0, merged: 0, duplicate_ignored: 0, failed: 0 };
      const usedPhones = [];

      for (let seq = 0; seq < args.count; seq += 1) {
        // About 6% are the same person enquiring again (from any source).
        const phone = usedPhones.length > 10 && chance(0.06) ? pick(usedPhones) : randomPhone();
        usedPhones.push(phone);

        // 40% central queue, 20% a team's queue, 40% assigned to someone (when people exist).
        const roll = Math.random();
        let placement;
        if (people.length > 0 && roll < 0.4) {
          const person = pick(people);
          placement = { assignedTo: person._id, team: person.team, region: person.region };
        } else if (teams.length > 0 && roll < 0.6) {
          const team = pick(teams);
          placement = { assignedTo: null, team: team._id, region: team.region };
        }

        try {
          const { outcome } = await ingestLead(enquiry(seq, phone), { placement });
          outcomes[outcome] += 1;
        } catch {
          outcomes.failed += 1;
        }
      }

      console.log(`\n✔ Sample leads added`);
      console.log(`\n  New leads:          ${outcomes.created}`);
      console.log(`  Merged repeats:     ${outcomes.merged}`);
      if (outcomes.failed) console.log(`  Skipped (invalid):  ${outcomes.failed}`);
      console.log(
        `\n  ${people.length} people and ${teams.length} teams found for assignment.` +
          (people.length === 0 ? ' Create users with teams to see assigned leads.' : '') +
          '\n',
      );
    }).catch((error) => fail(error.message));
  }
}
