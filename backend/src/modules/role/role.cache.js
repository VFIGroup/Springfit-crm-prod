/**
 * In-memory role cache, so checking permissions doesn't cost a database query on every request.
 *
 * Edits made on this server apply immediately (the entry is invalidated). Other server
 * instances pick them up within CACHE_TTL_MS. If roles ever need to update instantly across
 * many instances, swap this for Redis pub/sub invalidation.
 */
import { Role } from './role.model.js';

const CACHE_TTL_MS = 60 * 1000;
const cache = new Map();

/** Returns `{ id, name, slug, scope, permissions: Set }` or null if the role doesn't exist. */
export async function getCachedRole(roleId) {
  const key = String(roleId);
  const entry = cache.get(key);
  if (entry && entry.expiresAt > Date.now()) return entry.role;

  const doc = await Role.findById(key).select('name slug scope permissions').lean();
  const role = doc && {
    id: key,
    name: doc.name,
    slug: doc.slug,
    scope: doc.scope,
    permissions: new Set(doc.permissions),
  };
  cache.set(key, { role, expiresAt: Date.now() + CACHE_TTL_MS });
  return role;
}

/** Drop one role from the cache, or everything when called without an id. */
export function invalidateRoleCache(roleId) {
  if (roleId === undefined) cache.clear();
  else cache.delete(String(roleId));
}
