/**
 * Orbi's tools. Each runs as the person asking, through the same rules as the screens
 * (buildLeadFilter starts with their lead scope), and returns:
 *
 *   { forModel: short text for the AI, blocks: [what the screen shows] }
 *
 * The blocks (charts, tables, people, a message draft, a link to the Leads page) go to the
 * browser as they are, never through the AI, so the numbers on screen are the database's.
 * No tool returns a phone number or an email address. No tool changes anything: a message is
 * only drafted here, and the person sends it with the normal Messages API.
 */
import { readFileSync } from 'node:fs';
import { ORBI } from '#constants/ai.js';
import { MAX_MESSAGE_CHARS } from '#constants/chat.js';
import {
  LEAD_LIMITS,
  LEAD_BRANDS,
  LEAD_BRAND_KEYS,
  LEAD_SOURCE_INFO,
  LEAD_SOURCES,
  LEAD_STATUS_INFO,
  LEAD_STATUSES,
  LEAD_VIEWS,
} from '#constants/leads.js';
import { PERMISSIONS } from '#constants/permissions.js';
import { startOfDayIST } from '#modules/distribution/office-hours.js';
import {
  getSummary,
  buildLeadFilter,
  resolveAssignee,
  reassignmentFilter,
} from '#modules/lead/lead.service.js';
import { Lead } from '#modules/lead/lead.model.js';
import { isOnline } from '#modules/notification/presence.js';
import { Team } from '#modules/org/team.model.js';
import { User } from '#modules/user/user.model.js';
import { allowedFor, permissionList, searchFaq } from '#modules/help/help-content.js';
import { findLeadInScope } from '#modules/lead/lead.access.js';
import { LeadActivity } from '#modules/lead/lead-activity.model.js';
import { hasPermission } from '#utils/access-control.js';
import { escapeRegex } from '#utils/string.js';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;
const TIME_ZONE = 'Asia/Kolkata';
const MAX_GROUPS = 12;

const brandLabel = (key) => LEAD_BRANDS.find((brand) => brand.key === key)?.label ?? key;
const sourceLabel = (key) => LEAD_SOURCE_INFO.find((source) => source.key === key)?.label ?? key;
const statusLabel = (key) => LEAD_STATUS_INFO.find((status) => status.key === key)?.label ?? key;

// The words people use, mapped to the Leads page's tabs.
const VIEWS = {
  all: LEAD_VIEWS.ALL,
  mine: LEAD_VIEWS.MINE,
  unassigned: LEAD_VIEWS.UNASSIGNED,
  fresh: LEAD_VIEWS.NEW,
  followups: LEAD_VIEWS.FOLLOW_UPS,
  future: LEAD_VIEWS.FUTURE,
  reenquired: LEAD_VIEWS.REENQUIRED,
};
const VIEW_LABELS = {
  mine: 'mine',
  unassigned: 'unassigned',
  fresh: 'fresh',
  followups: 'follow-ups due',
  future: 'future',
  reenquired: 're-enquired',
};

const RANGES = ['today', 'yesterday', '7d', '30d', '90d', 'this_month', 'last_month', 'all'];
const RANGE_LABELS = {
  today: 'today',
  yesterday: 'yesterday',
  '7d': 'in the last 7 days',
  '30d': 'in the last 30 days',
  '90d': 'in the last 90 days',
  this_month: 'this month',
  last_month: 'last month',
};

// ---- Help guide --------------------------------------------------------------------------------

/** orbi-help.md, split into sections: "## key | Title | words people use | permissions". */
function loadHelp() {
  const text = readFileSync(new URL('./orbi-help.md', import.meta.url), 'utf8').replace(
    /<!--[\s\S]*?-->/g,
    '',
  );
  return text
    .split(/^## /m)
    .slice(1)
    .map((chunk) => {
      const [heading, ...body] = chunk.split('\n');
      const [key, title, words = '', permissions = ''] = heading.split('|').map((part) => part.trim());
      return { key, title, words, permissions: permissionList(permissions), body: body.join('\n').trim() };
    });
}
export const HELP_SECTIONS = loadHelp();

/** The guide's sections this person may read (a section's permissions: ANY of them). */
export const helpSectionsFor = (actor) =>
  HELP_SECTIONS.filter((section) => allowedFor(actor, section.permissions));

// ---- Shared filters ------------------------------------------------------------------------------

const leadFilterProperties = {
  range: {
    type: 'string',
    enum: RANGES,
    description:
      'When the leads were received (India time). 7d/30d/90d include today. Use "all" for any time. Ignored when from/to are given.',
  },
  from: { type: 'string', description: 'First day received, YYYY-MM-DD (India time), for other periods.' },
  to: { type: 'string', description: 'Last day received, YYYY-MM-DD (India time), inclusive.' },
  brand: { type: 'array', items: { type: 'string', enum: LEAD_BRAND_KEYS } },
  source: { type: 'array', items: { type: 'string', enum: Object.values(LEAD_SOURCES) } },
  status: {
    type: 'array',
    items: { type: 'string', enum: Object.values(LEAD_STATUSES) },
    description:
      'new = Fresh, follow_up, contacted, future, re_enquired, sale, junk (interested is retired).',
  },
  view: {
    type: 'string',
    enum: Object.keys(VIEWS),
    description:
      'A Leads tab: mine (assigned to the user), unassigned, fresh, followups (call-backs due today or overdue), future, reenquired. Default all.',
  },
  owner: { type: 'string', description: 'Only leads owned by this person: their name, or "me".' },
  team: { type: 'string', description: 'Only leads of this team (team name).' },
};

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const istDayStart = (day) => new Date(Date.parse(`${day}T00:00:00Z`) - IST_OFFSET_MS);

function startOfMonthIST(now, back = 0) {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth() - back, 1) - IST_OFFSET_MS);
}

/** { from, to, range (for the Leads page link), label } for the period asked about. */
export function periodFor({ range, from, to }, now = new Date()) {
  const today = startOfDayIST(now);
  if ((from && DAY_PATTERN.test(from)) || (to && DAY_PATTERN.test(to))) {
    const start = from && DAY_PATTERN.test(from) ? istDayStart(from) : null;
    const end = to && DAY_PATTERN.test(to) ? new Date(istDayStart(to).getTime() + DAY_MS - 1) : null;
    const label = start && end ? `from ${from} to ${to}` : start ? `since ${from}` : `until ${to}`;
    return { from: start, to: end, label, link: `${start?.toISOString() ?? ''}~${end?.toISOString() ?? ''}` };
  }
  switch (range) {
    case 'today':
      return { from: today, to: null, label: RANGE_LABELS.today, link: 'today' };
    case 'yesterday':
      return {
        from: new Date(today - DAY_MS),
        to: new Date(today - 1),
        label: RANGE_LABELS.yesterday,
        link: 'yesterday',
      };
    case '7d':
    case '30d':
    case '90d': {
      const days = Number.parseInt(range, 10);
      return {
        from: new Date(today - (days - 1) * DAY_MS),
        to: null,
        label: RANGE_LABELS[range],
        link: range,
      };
    }
    case 'this_month': {
      const start = startOfMonthIST(now);
      return { from: start, to: null, label: RANGE_LABELS.this_month, link: `${start.toISOString()}~` };
    }
    case 'last_month': {
      const start = startOfMonthIST(now, 1);
      const end = new Date(startOfMonthIST(now) - 1);
      return {
        from: start,
        to: end,
        label: RANGE_LABELS.last_month,
        link: `${start.toISOString()}~${end.toISOString()}`,
      };
    }
    default:
      return { from: null, to: null, label: '', link: '' };
  }
}

const list = (value) => (Array.isArray(value) ? value : value ? [value] : []);
const pick = (values, allowed) => [...new Set(list(values).filter((value) => allowed.includes(value)))];

/** People whose name matches, best first: exact name, then names starting with it, then the rest. */
async function matchPeople(name, { excludeId, limit = 8 } = {}) {
  const query = String(name ?? '').trim();
  if (!query) return [];
  const users = await User.find({
    isActive: true,
    name: { $regex: escapeRegex(query), $options: 'i' },
    ...(excludeId && { _id: { $ne: excludeId } }),
  })
    .select('name team title')
    .populate('team', 'name')
    .limit(50)
    .lean();
  const lower = query.toLowerCase();
  const rank = (user) => {
    const own = user.name.toLowerCase();
    if (own === lower) return 0;
    if (own.startsWith(lower)) return 1;
    return own.split(/\s+/).some((word) => word.startsWith(lower)) ? 2 : 3;
  };
  return users
    .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
    .slice(0, limit)
    .map((user) => ({ ...user, exact: rank(user) === 0 }));
}

/** The one match to use, or a question to ask when there are several (or none). */
function single(matches, what) {
  if (matches.length === 0) return { problem: `Nobody called "${what}" was found.` };
  const exact = matches.filter((match) => match.exact);
  if (exact.length === 1) return { match: exact[0] };
  if (matches.length === 1) return { match: matches[0] };
  return {
    problem: `Several people match "${what}": ${matches
      .map((match) => `${match.name}${match.team?.name ? ` (${match.team.name})` : ''}`)
      .join(', ')}. Ask which one.`,
    matches,
  };
}

/**
 * The lead filter for a tool's input, through the Leads page's own filter (scope first), and the
 * same filters as a Leads page address. Returns { problem } when a name doesn't resolve.
 */
async function resolveLeadFilter(actor, input, now) {
  const filters = { view: VIEWS[input.view] ?? LEAD_VIEWS.ALL };
  const link = new URLSearchParams();
  const said = [];

  if (input.view && input.view !== 'all' && VIEWS[input.view]) {
    link.set('view', VIEWS[input.view]);
    said.push(VIEW_LABELS[input.view]);
  }
  const brands = pick(input.brand, LEAD_BRAND_KEYS);
  const sources = pick(input.source, Object.values(LEAD_SOURCES));
  const statuses = pick(input.status, Object.values(LEAD_STATUSES));
  if (brands.length) {
    filters.brand = brands;
    link.set('brand', brands.join(','));
    said.push(brands.map(brandLabel).join(' or '));
  }
  if (sources.length) {
    filters.source = sources;
    link.set('source', sources.join(','));
    said.push(`from ${sources.map(sourceLabel).join(' or ')}`);
  }
  if (statuses.length) {
    filters.status = statuses;
    link.set('status', statuses.join(','));
    said.push(`status ${statuses.map(statusLabel).join(' or ')}`);
  }

  const owner = String(input.owner ?? '').trim();
  if (owner) {
    if (/^(me|my|mine|myself)$/i.test(owner)) {
      filters.ownerId = actor.id;
      said.push('owned by you');
    } else {
      const found = single(await matchPeople(owner), owner);
      if (found.problem) return { problem: found.problem };
      filters.ownerId = String(found.match._id);
      said.push(`owned by ${found.match.name}`);
    }
    link.set('owner', filters.ownerId);
  }

  const teamName = String(input.team ?? '').trim();
  if (teamName) {
    const teams = await Team.find({ isActive: true, name: { $regex: escapeRegex(teamName), $options: 'i' } })
      .select('name')
      .limit(10)
      .lean();
    const exact = teams.filter((team) => team.name.toLowerCase() === teamName.toLowerCase());
    const team = exact.length === 1 ? exact[0] : teams.length === 1 ? teams[0] : null;
    if (!team) {
      return {
        problem: teams.length
          ? `Several teams match "${teamName}": ${teams.map((item) => item.name).join(', ')}. Ask which one.`
          : `No team called "${teamName}". Brands are filtered with brand, not team.`,
      };
    }
    filters.teamId = String(team._id);
    link.set('team', filters.teamId);
    said.push(`team ${team.name}`);
  }

  const period = periodFor(input, now);
  if (period.from) filters.from = period.from;
  if (period.to) filters.to = period.to;
  if (period.link) link.set('range', period.link);
  if (period.label) said.push(`received ${period.label}`);

  return {
    filter: buildLeadFilter(actor, filters),
    period,
    href: `/leads${link.size ? `?${link}` : ''}`,
    described: said.join(', ') || 'all active leads you can see',
  };
}

const NO_LEADS = {
  forModel: 'This person has no access to leads in the CRM, so lead questions cannot be answered.',
  blocks: [],
};

// ---- lead_report ------------------------------------------------------------------------------

const GROUPS = ['none', 'time', 'source', 'brand', 'status', 'owner', 'team'];

/** Time buckets for a chart over the period: hours for one day, days up to 92, else months. */
function timeBuckets(period, now) {
  const from = period.from ?? new Date(startOfDayIST(now) - 29 * DAY_MS);
  const to = period.to ?? now;
  const span = to - from;
  if (span <= DAY_MS) {
    const hours = Math.max(1, Math.ceil(span / HOUR_MS));
    return {
      unit: 'hour',
      from,
      keys: Array.from({ length: Math.min(hours, 24) }, (_, hour) => String(hour).padStart(2, '0')),
    };
  }
  if (span <= 92 * DAY_MS) {
    const keys = [];
    for (let day = startOfDayIST(from); day <= to; day = new Date(day.getTime() + DAY_MS)) {
      keys.push(new Date(day.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10));
    }
    return { unit: 'day', from, keys };
  }
  const keys = [];
  const first = new Date(from.getTime() + IST_OFFSET_MS);
  const last = new Date(to.getTime() + IST_OFFSET_MS);
  for (
    let month = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), 1));
    month <= last;
    month = new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 1, 1))
  ) {
    keys.push(month.toISOString().slice(0, 7));
  }
  return { unit: 'month', from, keys };
}

const TIME_FORMATS = { hour: '%H', day: '%Y-%m-%d', month: '%Y-%m' };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function timeLabel(key, unit) {
  if (unit === 'hour') {
    const hour = Number(key);
    return `${hour % 12 || 12}${hour < 12 ? 'am' : 'pm'}`;
  }
  const [year, month, day] = key.split('-').map(Number);
  return unit === 'day' ? `${day} ${MONTHS[month - 1]}` : `${MONTHS[month - 1]} ${year}`;
}

async function namesFor(model, ids) {
  const rows = await model
    .find({ _id: { $in: ids.filter(Boolean) } })
    .select('name')
    .lean();
  return new Map(rows.map((row) => [String(row._id), row.name]));
}

async function leadReport(actor, input, now) {
  if (!hasPermission(actor, PERMISSIONS.LEAD_VIEW)) return NO_LEADS;
  const resolved = await resolveLeadFilter(actor, input, now);
  if (resolved.problem) return { forModel: resolved.problem, blocks: [] };
  const groupBy = GROUPS.includes(input.group_by) ? input.group_by : 'none';
  const match = Lead.find(resolved.filter).cast();
  const total = await Lead.countDocuments(match);

  const blocks = [
    { type: 'stat', value: total, label: total === 1 ? 'lead' : 'leads', note: resolved.described },
  ];
  let breakdown = '';

  if (groupBy !== 'none' && total > 0) {
    if (groupBy === 'time') {
      const buckets = timeBuckets(resolved.period, now);
      const rows = await Lead.aggregate([
        { $match: { $and: [match, { receivedAt: { $gte: buckets.from } }] } },
        {
          $group: {
            _id: {
              $dateToString: { format: TIME_FORMATS[buckets.unit], date: '$receivedAt', timezone: TIME_ZONE },
            },
            count: { $sum: 1 },
          },
        },
      ]);
      const counts = new Map(rows.map((row) => [row._id, row.count]));
      const data = buckets.keys.map((key) => ({
        label: timeLabel(key, buckets.unit),
        value: counts.get(key) ?? 0,
      }));
      blocks.push({
        type: 'chart',
        kind: 'time',
        // With no period asked for, the trend covers the last 30 days (the total above is all time).
        title: `Leads by ${buckets.unit}${resolved.period.from ? '' : ', last 30 days'}`,
        data,
      });
      const busiest = data.reduce((best, item) => (item.value > best.value ? item : best), data[0]);
      breakdown = `By ${buckets.unit}: ${data
        .filter((item) => item.value > 0)
        .slice(-31)
        .map((item) => `${item.label} ${item.value}`)
        .join(', ')}. Busiest: ${busiest.label} (${busiest.value}).`;
    } else {
      const field = {
        source: '$source',
        brand: '$brand',
        status: '$status',
        owner: '$assignedTo',
        team: '$team',
      }[groupBy];
      const rows = await Lead.aggregate([
        { $match: match },
        { $group: { _id: field, count: { $sum: 1 } } },
        { $sort: { count: -1, _id: 1 } },
      ]);
      const names =
        groupBy === 'owner'
          ? await namesFor(
              User,
              rows.map((row) => row._id),
            )
          : groupBy === 'team'
            ? await namesFor(
                Team,
                rows.map((row) => row._id),
              )
            : null;
      const label = (key) => {
        if (groupBy === 'source') return sourceLabel(key);
        if (groupBy === 'brand') return brandLabel(key);
        if (groupBy === 'status') return statusLabel(key);
        if (!key) return groupBy === 'owner' ? 'Unassigned' : 'No team';
        return names.get(String(key)) ?? 'Someone who has left';
      };
      let data = rows.map((row) => ({ label: label(row._id), value: row.count }));
      if (data.length > MAX_GROUPS) {
        const rest = data.slice(MAX_GROUPS - 1).reduce((sum, item) => sum + item.value, 0);
        data = [...data.slice(0, MAX_GROUPS - 1), { label: 'Others', value: rest }];
      }
      blocks.push({ type: 'chart', kind: 'bars', title: `Leads by ${groupBy}`, data });
      breakdown = `By ${groupBy}: ${data.map((item) => `${item.label} ${item.value}`).join(', ')}.`;
    }
  }
  blocks.push({ type: 'link', label: 'Open in Leads', to: resolved.href });

  return {
    forModel: `${total} leads (${resolved.described}). ${breakdown} The screen shows the number${
      groupBy !== 'none' && total > 0 ? ', a chart' : ''
    } and an "Open in Leads" button for this list.`,
    blocks,
  };
}

// ---- list_leads -------------------------------------------------------------------------------

const SORTS = {
  newest: { receivedAt: -1, _id: -1 },
  oldest: { receivedAt: 1, _id: 1 },
  follow_up: { nextFollowUpAt: 1, _id: 1 },
};

const istMoment = new Intl.DateTimeFormat('en-IN', {
  timeZone: TIME_ZONE,
  day: 'numeric',
  month: 'short',
  hour: 'numeric',
  minute: '2-digit',
});

function leadRow(lead) {
  return {
    id: String(lead._id),
    name: lead.name,
    brand: brandLabel(lead.brand),
    status: statusLabel(lead.status),
    statusTone: LEAD_STATUS_INFO.find((status) => status.key === lead.status)?.tone ?? 'neutral',
    owner: lead.assignedTo?.name ?? null,
    receivedAt: lead.receivedAt,
    followUpAt: lead.nextFollowUpAt ?? null,
  };
}

async function listLeadsTool(actor, input, now) {
  if (!hasPermission(actor, PERMISSIONS.LEAD_VIEW)) return NO_LEADS;
  const resolved = await resolveLeadFilter(actor, input, now);
  if (resolved.problem) return { forModel: resolved.problem, blocks: [] };
  const limit = Math.min(Math.max(Number(input.limit) || 10, 1), ORBI.listRows);
  const sort = SORTS[input.sort] ?? (input.view === 'followups' ? SORTS.follow_up : SORTS.newest);
  const [leads, total] = await Promise.all([
    Lead.find(resolved.filter)
      .sort(sort)
      .limit(limit)
      .select('name brand status assignedTo receivedAt nextFollowUpAt')
      .populate('assignedTo', 'name')
      .lean(),
    Lead.countDocuments(resolved.filter),
  ]);
  const rows = leads.map(leadRow);
  const lines = rows.map(
    (row) =>
      `${row.name} | ${row.brand} | ${row.status} | ${row.owner ?? 'unassigned'} | received ${istMoment.format(row.receivedAt)}${
        row.followUpAt ? ` | call back ${istMoment.format(row.followUpAt)}` : ''
      }`,
  );
  return {
    forModel: `${total} leads (${resolved.described}); the first ${rows.length} are listed on screen:\n${lines.join('\n')}`,
    blocks: [
      { type: 'leads', title: resolved.described, total, rows },
      {
        type: 'link',
        label: total > rows.length ? `See all ${total} in Leads` : 'Open in Leads',
        to: resolved.href,
      },
    ],
  };
}

// ---- my_day -----------------------------------------------------------------------------------

async function myDay(actor, _input, now) {
  if (!hasPermission(actor, PERMISSIONS.LEAD_VIEW)) return NO_LEADS;
  const today = startOfDayIST(now);
  const endOfToday = new Date(today.getTime() + DAY_MS - 1);
  const mine = buildLeadFilter(actor, { view: LEAD_VIEWS.MINE });
  const due = { $and: [mine, { isOpen: true, nextFollowUpAt: { $ne: null, $lte: endOfToday } }] };
  const [overdue, dueLater, summary, receivedToday, dueLeads] = await Promise.all([
    Lead.countDocuments({ $and: [due, { nextFollowUpAt: { $lt: now } }] }),
    Lead.countDocuments({ $and: [due, { nextFollowUpAt: { $gte: now } }] }),
    getSummary(actor),
    Lead.countDocuments(buildLeadFilter(actor, { view: LEAD_VIEWS.ALL, from: today })),
    Lead.find(due)
      .sort({ nextFollowUpAt: 1 })
      .limit(8)
      .select('name brand status assignedTo receivedAt nextFollowUpAt')
      .populate('assignedTo', 'name')
      .lean(),
  ]);
  const canAssign = hasPermission(actor, PERMISSIONS.LEAD_ASSIGN);
  const waiting = summary.waiting.count;
  const rows = dueLeads.map(leadRow);
  return {
    forModel: [
      `Call-backs overdue: ${overdue}. Still due later today: ${dueLater}.`,
      canAssign
        ? `New leads waiting for an owner: ${waiting}.`
        : `Fresh leads of theirs not called yet: ${waiting}.`,
      `Leads received today (everything they can see): ${receivedToday}.`,
      rows.length
        ? `Next call-backs: ${rows.map((row) => `${row.name} (${istMoment.format(row.followUpAt)})`).join(', ')}.`
        : '',
      'The screen shows these numbers and the call-back list.',
    ]
      .filter(Boolean)
      .join(' '),
    blocks: [
      {
        type: 'stats',
        items: [
          { label: 'Overdue call-backs', value: overdue, tone: overdue > 0 ? 'warn' : 'ok' },
          { label: 'Due later today', value: dueLater },
          { label: canAssign ? 'Waiting for an owner' : 'Fresh to call', value: waiting },
          { label: 'Received today', value: receivedToday },
        ],
      },
      ...(rows.length ? [{ type: 'leads', title: 'Call-backs due', total: overdue + dueLater, rows }] : []),
      { type: 'link', label: 'Open Follow-ups', to: '/leads?view=followups' },
    ],
  };
}

// ---- find_people ------------------------------------------------------------------------------

// Roles shown as "Management" to people who can't see users (Orbi doesn't point staff at admins).
const MANAGEMENT_ROLES = new Set(['super-admin', 'admin', 'developer']);
const roleNameFor = (actor, role) =>
  !role
    ? null
    : MANAGEMENT_ROLES.has(role.slug) && !hasPermission(actor, PERMISSIONS.USER_VIEW)
      ? 'Management'
      : role.name;

async function findPeople(actor, input) {
  const conditions = [{ isActive: true }];
  const said = [];
  if (input.name?.trim()) {
    conditions.push({ name: { $regex: escapeRegex(input.name.trim()), $options: 'i' } });
    said.push(`named "${input.name.trim()}"`);
  }
  const brand = LEAD_BRAND_KEYS.includes(input.brand) ? input.brand : null;
  const teamName = input.team?.trim();
  if (brand || teamName) {
    const teams = await Team.find({
      isActive: true,
      ...(brand && { brand }),
      ...(teamName && { name: { $regex: escapeRegex(teamName), $options: 'i' } }),
    })
      .select('name')
      .lean();
    if (teams.length === 0) {
      return { forModel: `No team found for ${brand ? brandLabel(brand) : `"${teamName}"`}.`, blocks: [] };
    }
    conditions.push({ team: { $in: teams.map((team) => team._id) } });
    said.push(`in ${teams.map((team) => team.name).join(', ')}`);
  }
  if (conditions.length === 1) return { forModel: 'Give a name, a team or a brand to look for.', blocks: [] };

  const filter = { $and: conditions };
  const [users, total] = await Promise.all([
    User.find(filter)
      .select('name team role title')
      .populate('team', 'name')
      .populate('role', 'name slug')
      .sort({ name: 1 })
      .limit(30)
      .lean(),
    User.countDocuments(filter),
  ]);
  const rows = users.map((user) => ({
    id: String(user._id),
    name: user.name,
    team: user.team?.name ?? null,
    role: roleNameFor(actor, user.role),
    title: user.title || null,
    online: isOnline(user._id),
  }));
  return {
    forModel: `${total} people ${said.join(' ')}${total > rows.length ? ` (first ${rows.length} shown)` : ''}: ${rows
      .map(
        (row) =>
          `${row.name} (${[row.team, row.role].filter(Boolean).join(', ')}${row.online ? ', online' : ''})`,
      )
      .join('; ')}. The list is on screen.`,
    blocks: [{ type: 'people', title: said.join(' '), total, rows }],
  };
}

// ---- draft_message ----------------------------------------------------------------------------

async function draftMessage(actor, input) {
  const text = String(input.text ?? '').trim();
  if (!text) return { forModel: 'Ask what the message should say.', blocks: [] };
  if (text.length > MAX_MESSAGE_CHARS) {
    return { forModel: `Too long: a message can have ${MAX_MESSAGE_CHARS} characters at most.`, blocks: [] };
  }
  let person;
  if (input.person_id && /^[a-f\d]{24}$/i.test(input.person_id)) {
    person = await User.findOne({ _id: input.person_id, isActive: true })
      .select('name team')
      .populate('team', 'name')
      .lean();
  }
  if (!person) {
    const found = single(await matchPeople(input.to, { excludeId: actor.id }), input.to ?? '');
    if (found.problem) {
      return {
        forModel: found.matches
          ? `${found.problem} (ids: ${found.matches.map((match) => `${match.name}=${match._id}`).join(', ')})`
          : found.problem,
        blocks: found.matches
          ? [
              {
                type: 'people',
                title: `Who did you mean?`,
                total: found.matches.length,
                rows: found.matches.map((match) => ({
                  id: String(match._id),
                  name: match.name,
                  team: match.team?.name ?? null,
                  role: null,
                  title: match.title || null,
                  online: isOnline(match._id),
                })),
              },
            ]
          : [],
      };
    }
    person = found.match;
  }
  if (String(person._id) === String(actor.id)) return { forModel: 'That is the user themself.', blocks: [] };
  return {
    forModel: `A draft to ${person.name} is on screen. NOT sent: the user checks it, can edit it, and presses Send.`,
    blocks: [
      {
        type: 'draft',
        to: { id: String(person._id), name: person.name, team: person.team?.name ?? null },
        text,
      },
    ],
  };
}

// ---- crm_help ---------------------------------------------------------------------------------

function crmHelp(actor, input) {
  const keys = list(input.topics).slice(0, 2);
  const sections = helpSectionsFor(actor).filter((section) => keys.includes(section.key));
  if (sections.length === 0) {
    return {
      forModel:
        'Not part of this user\'s CRM (their role has no access to it). Say "That\'s for your admin."',
      blocks: [],
    };
  }
  return {
    forModel: sections.map((section) => `${section.title}\n${section.body}`).join('\n\n'),
    blocks: [],
  };
}

// ---- help_faq ---------------------------------------------------------------------------------

async function helpFaq(actor, input) {
  const found = await searchFaq(actor, input.question);
  if (found.length === 0) return { forModel: 'No FAQ matches.', blocks: [] };
  return {
    forModel: found.map((entry) => `Q: ${entry.question}\nA: ${entry.answer}`).join('\n\n'),
    blocks: [],
  };
}

// ---- this_lead --------------------------------------------------------------------------------

// Phone numbers and emails typed into notes never reach the AI.
const scrub = (text) =>
  String(text ?? '')
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[email]')
    .replace(/\+?\d[\d\s-]{7,}\d/g, '[number]')
    .slice(0, 300);

const ACTIVITY_WORDS = {
  received: 'received',
  re_enquired: 'enquired again',
  assigned: 'assigned',
  call_logged: 'call',
  status_changed: 'status changed',
  note: 'note',
  transferred: 'transferred',
  handed_over: 'handed over from the IVR desk',
  merged: 'merged with a duplicate',
};

/** The lead open on screen: details and the latest timeline, for summaries and call tips. */
async function thisLead(actor, _input, now, context = {}) {
  if (!context.leadId) return { forModel: 'No lead is open on screen.', blocks: [] };
  let lead;
  try {
    lead = await findLeadInScope(actor, context.leadId, {
      populate: [{ path: 'assignedTo', select: 'name' }],
    });
  } catch {
    return { forModel: 'That lead is not one this user can see.', blocks: [] };
  }
  const activities = await LeadActivity.find({ lead: lead._id }).sort({ createdAt: -1 }).limit(8).lean();
  const when = (date) => (date ? istMoment.format(new Date(date)) : 'never');
  const lines = [
    `Lead: ${lead.name}, ${brandLabel(lead.brand)}, status ${statusLabel(lead.status)}, from ${sourceLabel(lead.source)}.`,
    `Owner: ${lead.assignedTo?.name ?? 'nobody yet'}. Received ${when(lead.receivedAt)}. Enquiries: ${lead.enquiryCount ?? 1}.`,
    `Interested in: ${scrub(lead.interest) || 'not noted'}. City: ${lead.city || 'not noted'}.`,
    `Last call: ${when(lead.lastCallAt)}${lead.lastCallOutcome ? ` (${lead.lastCallOutcome})` : ''}. Next call-back: ${lead.nextFollowUpAt ? when(lead.nextFollowUpAt) : 'none'}.`,
    'Latest timeline (newest first):',
    ...activities.map((activity) => {
      const data = activity.data ?? {};
      const extra = [
        data.outcome,
        data.to && typeof data.to === 'string' ? statusLabel(data.to) : null,
        data.note,
        data.text,
      ]
        .filter(Boolean)
        .map(scrub)
        .join(' · ');
      return `- ${when(activity.createdAt)}: ${ACTIVITY_WORDS[activity.type] ?? activity.type}${extra ? ` (${extra})` : ''}`;
    }),
  ];
  return { forModel: lines.join('\n'), blocks: [] };
}

// ---- The list the AI sees ---------------------------------------------------------------------

const TOOLS = [
  {
    name: 'lead_report',
    leads: true,
    description:
      'Count leads, optionally broken down by time, source, brand, status, owner or team. Use for "how many", trends, comparisons and charts. The screen shows the number, a chart and an Open in Leads button.',
    schema: {
      type: 'object',
      properties: {
        ...leadFilterProperties,
        group_by: {
          type: 'string',
          enum: GROUPS,
          description: 'time = by hour/day/month across the period (a trend chart). none = just the count.',
        },
      },
    },
    run: leadReport,
  },
  {
    name: 'list_leads',
    leads: true,
    description: `List leads (name, brand, status, owner, received, call-back time) as a table on screen, at most ${ORBI.listRows}, with a link to the full list.`,
    schema: {
      type: 'object',
      properties: {
        ...leadFilterProperties,
        sort: { type: 'string', enum: Object.keys(SORTS) },
        limit: { type: 'integer', minimum: 1, maximum: ORBI.listRows },
      },
    },
    run: listLeadsTool,
  },
  {
    name: 'my_day',
    leads: true,
    description:
      "The user's day: overdue and today's call-backs, fresh leads waiting, leads received today, and the next call-backs.",
    schema: { type: 'object', properties: {} },
    run: myDay,
  },
  {
    name: 'find_people',
    description:
      'Find colleagues by name, team or brand (e.g. everyone in the Amore teams), with team, role and whether they are online.',
    schema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        team: { type: 'string', description: 'Team name or part of it.' },
        brand: { type: 'string', enum: LEAD_BRAND_KEYS, description: "The brand's teams." },
      },
    },
    run: findPeople,
  },
  {
    name: 'draft_message',
    description:
      'Prepare a Messages (staff chat) message to one colleague. Shows an editable draft with a Send button: it is NOT sent by this tool. Write the text the user wants to send, in their words and language.',
    schema: {
      type: 'object',
      properties: {
        to: { type: 'string', description: "The colleague's name." },
        person_id: { type: 'string', description: 'Their id, when an earlier answer listed several people.' },
        text: { type: 'string', description: 'The message.' },
      },
      required: ['text'],
    },
    run: draftMessage,
  },
];

/** crm_help lists only the guide's sections this person may read. */
function crmHelpTool(actor) {
  const sections = helpSectionsFor(actor);
  return {
    name: 'crm_help',
    help: true,
    description: `How to do things in the CRM (screens, buttons, who can do what). Topics: ${sections
      .map((section) => `${section.key} (${section.title})`)
      .join(', ')}.`,
    schema: {
      type: 'object',
      properties: {
        topics: {
          type: 'array',
          items: { type: 'string', enum: sections.map((section) => section.key) },
          minItems: 1,
          maxItems: 2,
        },
      },
      required: ['topics'],
    },
    run: crmHelp,
  };
}

const HELP_FAQ_TOOL = {
  name: 'help_faq',
  help: true,
  description:
    'Search the CRM\'s frequently asked questions (problems, "why can\'t I…", "where is…"). Give the question in English keywords.',
  schema: {
    type: 'object',
    properties: { question: { type: 'string', description: 'The question, as keywords.' } },
    required: ['question'],
  },
  run: helpFaq,
};

const REASSIGNMENT_TOOL = {
  name: 'draft_reassignment',
  description:
    "Preview moving one person's open leads received today (IST) to another person. Permanent ownership change on click only. No future routing or automatic return.",
  schema: {
    type: 'object',
    properties: { from: { type: 'string' }, to: { type: 'string' } },
    required: ['from', 'to'],
  },
  async run(actor, input, now) {
    const problem = (forModel) => ({ forModel, blocks: [] });
    const people = [];
    for (const name of [input.from, input.to]) {
      const matches = await matchPeople(name);
      if (matches.length !== 1) return problem('Ask for a unique full name for ' + name + '.');
      people.push(matches[0]);
    }
    const [from, to] = people;
    if (String(from._id) === String(to._id)) return problem('Choose two different people.');
    try {
      await resolveAssignee(actor, to._id);
    } catch (error) {
      if (error.code === 'INVALID_ASSIGNEE')
        return problem('That recipient cannot receive leads. Choose another sales person.');
      throw error;
    }
    const leads = await Lead.find(reassignmentFilter(actor, from._id, now))
      .select('_id')
      .limit(LEAD_LIMITS.bulkIds + 1)
      .lean();
    if (!leads.length) return problem('No open leads received today in your scope for ' + from.name + '.');
    if (leads.length > LEAD_LIMITS.bulkIds)
      return problem(
        'Too many leads for one assignment. Use the Leads page in batches of ' + LEAD_LIMITS.bulkIds + '.',
      );
    const person = (user) => ({ id: String(user._id), name: user.name });
    return {
      forModel: `Preview only. ${leads.length} open leads received today from ${from.name} to ${to.name}. Ask the user to review and click to confirm. Ownership will not revert automatically.`,
      blocks: [
        {
          type: 'reassignment',
          from: person(from),
          to: person(to),
          leadIds: leads.map((lead) => String(lead._id)),
          dayStart: startOfDayIST(now).toISOString(),
        },
      ],
    };
  },
};

const THIS_LEAD_TOOL = {
  name: 'this_lead',
  leads: true,
  description:
    'The lead open on the user\'s screen: details and latest timeline. Use for "summarise this lead", "what should I say on the call", "when did we last call". No contact details.',
  schema: { type: 'object', properties: {} },
  run: thisLead,
};

/**
 * The tools this person can use, in a fixed order: lead tools only with lead access, the open lead
 * only when one is on screen, and in help mode (the Help page's bot) only the how-to tools.
 */
export function toolsFor(actor, { mode = 'orbi', leadId = null } = {}) {
  const help = [crmHelpTool(actor), HELP_FAQ_TOOL];
  if (mode === 'help') return help;
  const canLeads = hasPermission(actor, PERMISSIONS.LEAD_VIEW);
  return [
    ...TOOLS.filter((tool) => !tool.leads || canLeads),
    ...(canLeads && hasPermission(actor, PERMISSIONS.LEAD_ASSIGN) ? [REASSIGNMENT_TOOL] : []),
    ...(canLeads && leadId ? [THIS_LEAD_TOOL] : []),
    ...help,
  ];
}

/** Runs one tool call. Never throws: a problem goes back to the AI as text. */
export async function runTool(actor, name, input, now = new Date(), context = {}) {
  const tool = toolsFor(actor, context).find((item) => item.name === name);
  if (!tool) return { forModel: `Unknown tool ${name}.`, blocks: [] };
  return tool.run(actor, input ?? {}, now, context);
}
