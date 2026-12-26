/**
 * Segments: saved groups of contacts for one brand.
 *   static   members picked by hand, added from a filter, or imported; fixed until edited
 *   dynamic  saved conditions, worked out again on every count, preview and campaign audience
 *
 * Counts on the segment (counts.contacts / counts.eligible) are for the whole brand and are
 * refreshed on save, on "Recalculate" and every 15 minutes. Anyone with a narrower scope gets live
 * counts for what they can see instead.
 */
import { AUDIT_ACTIONS } from '#modules/audit/audit-log.model.js';
import { recordAudit } from '#modules/audit/audit.service.js';
import { Team } from '#modules/org/team.model.js';
import { User } from '#modules/user/user.model.js';
import { ApiError } from '#utils/api-error.js';
import { paginationMeta, skipFor } from '#utils/pagination.js';
import { escapeRegex } from '#utils/string.js';
import { andFilters, audienceScopeFilter, seesWholeAudience } from './audience.access.js';
import {
  AUDIENCE_LIMITS as LIMITS,
  CONTACT_SORTS,
  SEGMENT_STATUSES,
  SEGMENT_TYPES,
} from './audience.constants.js';
import { AudienceContact, AudienceSegment, AudienceTag } from './audience.model.js';
import { contactQueryFilter, countPair, oid, segmentMatchFilter, slowQuery } from './audience.query.js';
import { toContactDTOs } from './audience.serializer.js';
import { textKey } from './audience.sync.js';
import { conditionRefs, countRules, emptyConditions, normalizeConditions } from './segment.compiler.js';

const idOf = (value) => (value ? String(value._id ?? value) : null);

async function findSegment(id) {
  const segment = await AudienceSegment.findById(id);
  if (!segment) throw ApiError.notFound('Segment not found');
  return segment;
}

/** Tags in the conditions must be this brand's (brand isolation). */
async function checkRefs(brand, conditions) {
  const refs = conditionRefs(conditions);
  if (refs.tag.length) {
    const found = await AudienceTag.countDocuments({ _id: { $in: refs.tag }, brand });
    if (found !== refs.tag.length) {
      throw ApiError.badRequest('A tag in these conditions belongs to another brand or no longer exists', {
        code: 'SEGMENT_CONDITIONS_INVALID',
      });
    }
  }
}

/** Names for the ids in a condition tree, so the builder can show them. */
async function refLabels(conditions) {
  const refs = conditionRefs(conditions);
  const [tags, users, teams] = await Promise.all([
    AudienceTag.find({ _id: { $in: refs.tag } })
      .select('name color archived')
      .lean(),
    User.find({ _id: { $in: refs.user } })
      .select('name')
      .lean(),
    Team.find({ _id: { $in: refs.team } })
      .select('name')
      .lean(),
  ]);
  const map = (list, pick) => Object.fromEntries(list.map((item) => [String(item._id), pick(item)]));
  return {
    tag: map(tags, (tag) => ({ name: tag.name, color: tag.color, archived: tag.archived })),
    user: map(users, (user) => ({ name: user.name })),
    team: map(teams, (team) => ({ name: team.name })),
  };
}

async function namesFor(ids) {
  const users = await User.find({ _id: { $in: ids.filter(Boolean) } })
    .select('name')
    .lean();
  return new Map(users.map((user) => [String(user._id), user.name]));
}

function toSegmentDTO(segment, { names, counts } = {}) {
  const person = (id) => (id ? { id: idOf(id), name: names?.get(String(id)) ?? 'Someone' } : null);
  return {
    id: idOf(segment),
    name: segment.name,
    description: segment.description ?? '',
    brand: segment.brand,
    type: segment.type,
    status: segment.status,
    conditions: segment.type === SEGMENT_TYPES.DYNAMIC ? (segment.conditions ?? emptyConditions()) : null,
    ruleCount: segment.type === SEGMENT_TYPES.DYNAMIC ? countRules(segment.conditions) : 0,
    counts: counts ?? {
      contacts: segment.counts?.contacts ?? 0,
      eligible: segment.counts?.eligible ?? 0,
    },
    // Whole-brand counts as of this time (null: never calculated).
    calculatedAt: segment.counts?.calculatedAt ?? null,
    countsScope: counts ? 'yours' : 'brand',
    createdBy: person(segment.createdBy),
    createdAt: segment.createdAt,
    updatedBy: person(segment.updatedBy),
    updatedAt: segment.updatedAt,
    archivedAt: segment.archivedAt ?? null,
    duplicatedFrom: idOf(segment.duplicatedFrom),
  };
}

/** Recounts one segment for the whole brand and saves it. */
export async function recountSegment(segment) {
  const counts = await countPair(segmentMatchFilter(segment));
  const calculatedAt = new Date();
  await AudienceSegment.updateOne(
    { _id: segment._id },
    {
      $set: {
        'counts.contacts': counts.contacts,
        'counts.eligible': counts.eligible,
        'counts.calculatedAt': calculatedAt,
      },
    },
    { timestamps: false },
  );
  return { ...counts, calculatedAt };
}

/** Every active segment (the background job, every 15 minutes). */
export async function recountAllSegments() {
  const segments = await AudienceSegment.find({ status: SEGMENT_STATUSES.ACTIVE }).lean();
  for (const segment of segments) {
    try {
      await recountSegment(segment);
    } catch {
      // A segment too slow to count keeps its last counts.
    }
  }
  return segments.length;
}

export async function listSegments(actor, query) {
  const filter = { status: query.status ?? SEGMENT_STATUSES.ACTIVE };
  if (query.brand) filter.brand = query.brand;
  if (query.type) filter.type = query.type;
  if (query.q) filter.nameKey = { $regex: new RegExp(escapeRegex(textKey(query.q))) };
  const sort =
    query.sort === 'name'
      ? { nameKey: 1, _id: 1 }
      : query.sort === 'contacts'
        ? { 'counts.contacts': -1, _id: -1 }
        : { updatedAt: -1, _id: -1 };
  const [segments, total] = await Promise.all([
    AudienceSegment.find(filter).sort(sort).skip(skipFor(query)).limit(query.limit).lean(),
    AudienceSegment.countDocuments(filter),
  ]);
  const names = await namesFor(segments.flatMap((segment) => [segment.createdBy, segment.updatedBy]));
  const whole = seesWholeAudience(actor);
  const scope = audienceScopeFilter(actor);
  const items = [];
  for (const segment of segments) {
    // A narrower scope never sees whole-brand numbers: live counts of what they can see.
    const counts = whole ? undefined : await countPair(andFilters(segmentMatchFilter(segment), scope));
    items.push(toSegmentDTO(segment, { names, counts }));
  }
  return { segments: items, pagination: paginationMeta(query, total) };
}

export async function getSegment(actor, id) {
  const segment = await findSegment(id);
  const counts = await countPair(andFilters(segmentMatchFilter(segment), audienceScopeFilter(actor)));
  const names = await namesFor([segment.createdBy, segment.updatedBy, segment.archivedBy]);
  return {
    segment: {
      ...toSegmentDTO(segment, { names, counts }),
      labels: segment.type === SEGMENT_TYPES.DYNAMIC ? await refLabels(segment.conditions) : null,
    },
  };
}

const SORT_DIR = (dir) => (dir === 'asc' ? 1 : -1);

/** A page of contacts for a filter, newest interaction first by default. */
export async function contactsPage(
  filter,
  { page = 1, limit = 20, sort = 'lastInteraction', dir = 'desc' } = {},
) {
  const field = CONTACT_SORTS[sort] ?? CONTACT_SORTS.lastInteraction;
  try {
    const contacts = await AudienceContact.find(filter)
      .sort({ [field]: SORT_DIR(dir), _id: SORT_DIR(dir) })
      .skip(skipFor({ page, limit }))
      .limit(limit)
      .maxTimeMS(LIMITS.queryTimeMs)
      .lean();
    return toContactDTOs(contacts);
  } catch (error) {
    throw slowQuery(error);
  }
}

/**
 * The live count and a page of matching contacts while someone builds a segment (not saved).
 * For a static segment being edited: its current members.
 */
export async function previewSegment(actor, body) {
  const now = new Date();
  let match;
  if (body.type === SEGMENT_TYPES.STATIC && body.segmentId) {
    const segment = await findSegment(body.segmentId);
    match = segmentMatchFilter(segment);
  } else {
    const conditions = normalizeConditions(body.conditions);
    await checkRefs(body.brand, conditions);
    match = segmentMatchFilter({ type: SEGMENT_TYPES.DYNAMIC, brand: body.brand, conditions }, { now });
  }
  const filter = andFilters(match, audienceScopeFilter(actor));
  const [counts, contacts] = await Promise.all([countPair(filter), contactsPage(filter, body)]);
  return {
    counts,
    contacts,
    pagination: paginationMeta({ page: body.page ?? 1, limit: body.limit ?? 20 }, counts.contacts),
  };
}

function nameConflict(error) {
  if (error?.code === 11000) {
    return ApiError.conflict('A segment with this name already exists for this brand', {
      code: 'SEGMENT_NAME_TAKEN',
    });
  }
  return error;
}

async function checkSegmentRoom(brand) {
  const count = await AudienceSegment.countDocuments({ brand, status: SEGMENT_STATUSES.ACTIVE });
  if (count >= LIMITS.segmentsPerBrand) {
    throw ApiError.badRequest(
      `A brand can have ${LIMITS.segmentsPerBrand} active segments. Archive some first.`,
      {
        code: 'SEGMENT_LIMIT',
      },
    );
  }
}

/**
 * Adds or removes static members. `contactIds`: picked contacts. `filter`: everyone matching the
 * contacts list's filters. Either way only the segment's brand, within the actor's scope.
 */
export async function changeMembers(actor, segment, { action, contactIds, filter, conditions }, requestInfo) {
  if (segment.type !== SEGMENT_TYPES.STATIC) {
    throw ApiError.badRequest('Only a static segment has members to add or remove', {
      code: 'SEGMENT_NOT_STATIC',
    });
  }
  if (segment.status !== SEGMENT_STATUSES.ACTIVE) {
    throw ApiError.badRequest('Restore this segment before changing who is in it', {
      code: 'SEGMENT_ARCHIVED',
    });
  }
  let target;
  if (contactIds) target = { _id: { $in: contactIds.map(oid) } };
  else if (conditions) {
    const clean = normalizeConditions(conditions);
    await checkRefs(segment.brand, clean);
    target = segmentMatchFilter({ type: SEGMENT_TYPES.DYNAMIC, brand: segment.brand, conditions: clean });
  } else target = await contactQueryFilter(actor, { ...(filter ?? {}), brand: segment.brand });
  const where = andFilters(target, { brand: segment.brand }, audienceScopeFilter(actor));

  if (action === 'add') {
    const count = await AudienceContact.countDocuments(where);
    if (count > LIMITS.bulkFilter) {
      throw ApiError.badRequest(`That is ${count} contacts; add at most ${LIMITS.bulkFilter} at a time`, {
        code: 'BULK_TOO_LARGE',
      });
    }
  }
  const update =
    action === 'add'
      ? andFilters(where, { [`staticSegments.${LIMITS.staticSegmentsPerContact - 1}`]: { $exists: false } })
      : where;
  const result = await AudienceContact.updateMany(
    update,
    action === 'add'
      ? { $addToSet: { staticSegments: segment._id } }
      : { $pull: { staticSegments: segment._id } },
    { timestamps: false },
  );
  await AudienceSegment.updateOne({ _id: segment._id }, { $set: { updatedBy: actor.id } });
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.AUDIENCE_MEMBERS_UPDATE,
    target: { type: 'audience_segment', id: segment._id },
    changes: { action, contacts: result.modifiedCount, by: contactIds ? 'selection' : 'filter' },
    requestInfo,
  });
  const counts = await recountSegment(segment);
  return { changed: result.modifiedCount, counts };
}

export async function createSegment(actor, body, requestInfo) {
  await checkSegmentRoom(body.brand);
  const dynamic = body.type === SEGMENT_TYPES.DYNAMIC;
  const conditions = dynamic ? normalizeConditions(body.conditions) : null;
  if (dynamic) await checkRefs(body.brand, conditions);
  let segment;
  try {
    segment = await AudienceSegment.create({
      brand: body.brand,
      name: body.name,
      nameKey: textKey(body.name),
      description: body.description ?? '',
      type: body.type,
      conditions,
      createdBy: actor.id,
      updatedBy: actor.id,
      duplicatedFrom: body.duplicatedFrom ?? null,
    });
  } catch (error) {
    throw nameConflict(error);
  }
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.AUDIENCE_SEGMENT_CREATE,
    target: { type: 'audience_segment', id: segment._id },
    changes: { name: segment.name, brand: segment.brand, type: segment.type, rules: countRules(conditions) },
    requestInfo,
  });
  // A static segment can start with picked contacts, or everyone matching a filter or conditions.
  if (!dynamic && (body.contactIds?.length || body.filter || body.conditions)) {
    await changeMembers(
      actor,
      segment,
      { action: 'add', contactIds: body.contactIds, filter: body.filter, conditions: body.conditions },
      requestInfo,
    );
  } else {
    await recountSegment(segment);
  }
  return getSegment(actor, segment._id);
}

export async function updateSegment(actor, id, body, requestInfo) {
  const segment = await findSegment(id);
  if (segment.status !== SEGMENT_STATUSES.ACTIVE) {
    throw ApiError.badRequest('Restore this segment before editing it', { code: 'SEGMENT_ARCHIVED' });
  }
  const changes = {};
  if (body.name !== undefined && body.name !== segment.name) {
    changes.name = { from: segment.name, to: body.name };
    segment.name = body.name;
    segment.nameKey = textKey(body.name);
  }
  if (body.description !== undefined && body.description !== segment.description) {
    changes.description = true;
    segment.description = body.description;
  }
  if (body.conditions !== undefined) {
    if (segment.type !== SEGMENT_TYPES.DYNAMIC) {
      throw ApiError.badRequest('A static segment has members, not conditions', {
        code: 'SEGMENT_NOT_DYNAMIC',
      });
    }
    const conditions = normalizeConditions(body.conditions);
    await checkRefs(segment.brand, conditions);
    if (JSON.stringify(conditions) !== JSON.stringify(segment.conditions)) {
      changes.conditions = { from: countRules(segment.conditions), to: countRules(conditions) };
      segment.conditions = conditions;
      segment.markModified('conditions');
    }
  }
  segment.updatedBy = actor.id;
  try {
    await segment.save();
  } catch (error) {
    throw nameConflict(error);
  }
  if (Object.keys(changes).length) {
    await recordAudit({
      actor,
      action: AUDIT_ACTIONS.AUDIENCE_SEGMENT_UPDATE,
      target: { type: 'audience_segment', id: segment._id },
      changes,
      requestInfo,
    });
  }
  await recountSegment(segment);
  return getSegment(actor, segment._id);
}

/** "Name (copy)", "Name (copy 2)", … the first one free in the brand. */
async function copyName(segment) {
  for (let n = 1; n < 50; n += 1) {
    const name = `${segment.name.slice(0, LIMITS.name - 10)} (copy${n > 1 ? ` ${n}` : ''})`;
    const taken = await AudienceSegment.exists({
      brand: segment.brand,
      nameKey: textKey(name),
      status: SEGMENT_STATUSES.ACTIVE,
    });
    if (!taken) return name;
  }
  return `${segment.name.slice(0, LIMITS.name - 20)} (copy ${Date.now() % 100000})`;
}

/** A copy of a segment (a static one keeps its members). */
export async function duplicateSegment(actor, id, requestInfo) {
  const source = await findSegment(id);
  await checkSegmentRoom(source.brand);
  const name = await copyName(source);
  const copy = await AudienceSegment.create({
    brand: source.brand,
    name,
    nameKey: textKey(name),
    description: source.description,
    type: source.type,
    conditions: source.conditions,
    createdBy: actor.id,
    updatedBy: actor.id,
    duplicatedFrom: source._id,
  }).catch((error) => {
    throw nameConflict(error);
  });
  if (source.type === SEGMENT_TYPES.STATIC) {
    await AudienceContact.updateMany(
      andFilters(
        { staticSegments: source._id },
        { [`staticSegments.${LIMITS.staticSegmentsPerContact - 1}`]: { $exists: false } },
      ),
      { $addToSet: { staticSegments: copy._id } },
      { timestamps: false },
    );
  }
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.AUDIENCE_SEGMENT_CREATE,
    target: { type: 'audience_segment', id: copy._id },
    changes: { name: copy.name, brand: copy.brand, type: copy.type, duplicatedFrom: String(source._id) },
    requestInfo,
  });
  await recountSegment(copy);
  return getSegment(actor, copy._id);
}

export async function setArchived(actor, id, archived, requestInfo) {
  const segment = await findSegment(id);
  const target = archived ? SEGMENT_STATUSES.ARCHIVED : SEGMENT_STATUSES.ACTIVE;
  if (segment.status === target) return getSegment(actor, id);
  if (!archived) await checkSegmentRoom(segment.brand);
  segment.status = target;
  segment.archivedAt = archived ? new Date() : null;
  segment.archivedBy = archived ? actor.id : null;
  segment.updatedBy = actor.id;
  try {
    await segment.save();
  } catch (error) {
    if (error?.code === 11000) {
      throw ApiError.conflict('An active segment already has this name. Rename that one first.', {
        code: 'SEGMENT_NAME_TAKEN',
      });
    }
    throw error;
  }
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.AUDIENCE_SEGMENT_ARCHIVE,
    target: { type: 'audience_segment', id: segment._id },
    changes: { archived, name: segment.name },
    requestInfo,
  });
  if (!archived) await recountSegment(segment);
  return getSegment(actor, id);
}

export async function recalculate(actor, id) {
  const segment = await findSegment(id);
  await recountSegment(segment);
  return getSegment(actor, id);
}

export { findSegment };
