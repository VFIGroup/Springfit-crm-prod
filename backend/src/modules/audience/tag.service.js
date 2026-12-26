/**
 * Tags: brand-specific labels on audience contacts ("VIP Customer", "Repeat Buyer"). A tag only ever
 * goes on contacts of its own brand. Archiving hides it from pickers but leaves it on contacts (and
 * in segment conditions) until someone removes it.
 */
import { AUDIT_ACTIONS } from '#modules/audit/audit-log.model.js';
import { recordAudit } from '#modules/audit/audit.service.js';
import { ApiError } from '#utils/api-error.js';
import { escapeRegex } from '#utils/string.js';
import { andFilters, audienceScopeFilter } from './audience.access.js';
import { AUDIENCE_LIMITS as LIMITS } from './audience.constants.js';
import { AudienceContact, AudienceTag } from './audience.model.js';
import { contactQueryFilter, oid } from './audience.query.js';
import { textKey } from './audience.sync.js';

const idOf = (value) => (value ? String(value._id ?? value) : null);

function toTag(tag, count) {
  return {
    id: idOf(tag),
    brand: tag.brand,
    name: tag.name,
    color: tag.color,
    description: tag.description ?? '',
    archived: Boolean(tag.archived),
    archivedAt: tag.archivedAt ?? null,
    contacts: count ?? null,
    createdAt: tag.createdAt,
    updatedAt: tag.updatedAt,
  };
}

async function findTag(id) {
  const tag = await AudienceTag.findById(id);
  if (!tag) throw ApiError.notFound('Tag not found');
  return tag;
}

const nameTaken = (error) =>
  error?.code === 11000
    ? ApiError.conflict('This brand already has a tag with that name', { code: 'TAG_NAME_TAKEN' })
    : error;

/** Tags with how many contacts (that the viewer can see) carry each. */
export async function listTags(actor, { brand, status = 'active', q }) {
  const filter = {};
  if (brand) filter.brand = brand;
  if (status === 'active') filter.archived = false;
  if (status === 'archived') filter.archived = true;
  if (q) filter.nameKey = { $regex: new RegExp(escapeRegex(textKey(q))) };
  const tags = await AudienceTag.find(filter)
    .sort({ brand: 1, nameKey: 1 })
    .limit(LIMITS.tagsPerBrand * 5)
    .lean();
  const counts = tags.length
    ? await AudienceContact.aggregate([
        { $match: andFilters({ tags: { $in: tags.map((tag) => tag._id) } }, audienceScopeFilter(actor)) },
        { $unwind: '$tags' },
        { $match: { tags: { $in: tags.map((tag) => tag._id) } } },
        { $group: { _id: '$tags', count: { $sum: 1 } } },
      ]).option({ maxTimeMS: LIMITS.queryTimeMs })
    : [];
  const byId = new Map(counts.map((row) => [String(row._id), row.count]));
  return { tags: tags.map((tag) => toTag(tag, byId.get(String(tag._id)) ?? 0)) };
}

export async function createTag(actor, body, requestInfo) {
  const existing = await AudienceTag.countDocuments({ brand: body.brand });
  if (existing >= LIMITS.tagsPerBrand) {
    throw ApiError.badRequest(`A brand can have ${LIMITS.tagsPerBrand} tags`, { code: 'TAG_LIMIT' });
  }
  let tag;
  try {
    tag = await AudienceTag.create({
      brand: body.brand,
      name: body.name,
      nameKey: textKey(body.name),
      color: body.color,
      description: body.description ?? '',
      createdBy: actor.id,
    });
  } catch (error) {
    throw nameTaken(error);
  }
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.AUDIENCE_TAG_UPDATE,
    target: { type: 'audience_tag', id: tag._id },
    changes: { created: tag.name, brand: tag.brand },
    requestInfo,
  });
  return { tag: toTag(tag.toObject(), 0) };
}

export async function updateTag(actor, id, body, requestInfo) {
  const tag = await findTag(id);
  const changes = {};
  if (body.name !== undefined && body.name !== tag.name) {
    changes.name = { from: tag.name, to: body.name };
    tag.name = body.name;
    tag.nameKey = textKey(body.name);
  }
  if (body.color !== undefined && body.color !== tag.color) {
    changes.color = { from: tag.color, to: body.color };
    tag.color = body.color;
  }
  if (body.description !== undefined) tag.description = body.description;
  if (body.archived !== undefined && body.archived !== tag.archived) {
    changes.archived = { from: tag.archived, to: body.archived };
    tag.archived = body.archived;
    tag.archivedAt = body.archived ? new Date() : null;
  }
  try {
    await tag.save();
  } catch (error) {
    throw nameTaken(error);
  }
  if (Object.keys(changes).length) {
    await recordAudit({
      actor,
      action: AUDIT_ACTIONS.AUDIENCE_TAG_UPDATE,
      target: { type: 'audience_tag', id: tag._id },
      changes,
      requestInfo,
    });
  }
  return { tag: toTag(tag.toObject()) };
}

/**
 * Adds and/or removes tags on contacts: picked ones (`contactIds`) or everyone matching the list's
 * filters (`filter`, which must name the brand). Tags must be the brand's own and, to be added,
 * not archived. Contacts of another brand are never touched.
 */
export async function tagContacts(actor, { brand, contactIds, filter, add = [], remove = [] }, requestInfo) {
  const ids = [...new Set([...add, ...remove])];
  const tags = await AudienceTag.find({ _id: { $in: ids } }).lean();
  if (tags.length !== ids.length || tags.some((tag) => tag.brand !== brand)) {
    throw ApiError.badRequest('Pick tags of this brand', { code: 'TAG_WRONG_BRAND' });
  }
  if (tags.some((tag) => add.includes(String(tag._id)) && tag.archived)) {
    throw ApiError.badRequest('An archived tag can’t be added. Restore it first.', { code: 'TAG_ARCHIVED' });
  }
  const target = contactIds
    ? { _id: { $in: contactIds.map(oid) } }
    : await contactQueryFilter(actor, { ...(filter ?? {}), brand });
  const where = andFilters(target, { brand }, audienceScopeFilter(actor));
  if (!contactIds) {
    const count = await AudienceContact.countDocuments(where);
    if (count > LIMITS.bulkFilter) {
      throw ApiError.badRequest(`That is ${count} contacts; tag at most ${LIMITS.bulkFilter} at a time`, {
        code: 'BULK_TOO_LARGE',
      });
    }
  }
  let added = 0;
  let removed = 0;
  if (add.length) {
    const result = await AudienceContact.updateMany(
      andFilters(where, { [`tags.${LIMITS.tagsPerContact - add.length}`]: { $exists: false } }),
      { $addToSet: { tags: { $each: add.map(oid) } } },
      { timestamps: false },
    );
    added = result.modifiedCount;
  }
  if (remove.length) {
    const result = await AudienceContact.updateMany(
      where,
      { $pull: { tags: { $in: remove.map(oid) } } },
      { timestamps: false },
    );
    removed = result.modifiedCount;
  }
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.AUDIENCE_CONTACT_TAGS,
    target: contactIds?.length === 1 ? { type: 'audience_contact', id: contactIds[0] } : undefined,
    changes: {
      brand,
      added: tags.filter((tag) => add.includes(String(tag._id))).map((tag) => tag.name),
      removed: tags.filter((tag) => remove.includes(String(tag._id))).map((tag) => tag.name),
      contacts: Math.max(added, removed),
      by: contactIds ? 'selection' : 'filter',
    },
    requestInfo,
  });
  return { added, removed };
}

/** Active tags of a brand by lower-case name (imports match tag names to these). */
export async function tagsByName(brand) {
  const tags = await AudienceTag.find({ brand, archived: false }).lean();
  return new Map(tags.map((tag) => [tag.nameKey, tag]));
}
