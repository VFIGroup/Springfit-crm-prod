/**
 * The segment builder's condition tree, as the API takes it (see backend segment.compiler.js):
 *   { type: 'group', op: 'and'|'or', children: [rule | group] }
 *   { type: 'rule', field, operator, value }
 * In the builder every node also has an `id` (React keys); `toApi` strips it.
 */

let counter = 0
const nextId = () => `n${(counter += 1)}`

export const newRule = (field) => ({ id: nextId(), type: 'rule', field: field?.key ?? '', operator: field?.ops[0] ?? '', value: defaultValue(field, field?.ops[0]) })
export const newGroup = (op = 'and', children = []) => ({ id: nextId(), type: 'group', op, children })
export const emptyTree = () => newGroup('and')

/** Gives every node of a saved tree an id. */
export function withIds(node) {
  if (!node) return emptyTree()
  if (node.type === 'group') return { ...node, id: nextId(), children: (node.children ?? []).map(withIds) }
  return { ...node, id: nextId() }
}

/** The value a rule starts with for a field and operator. */
export function defaultValue(field, operator, operators) {
  const kind = operators?.[operator]?.value ?? OPERATOR_KINDS[operator]
  if (!field || kind === 'none') return null
  if (kind === 'list') return []
  if (kind === 'range') return ['', '']
  if (field.type === 'boolean') return true
  return ''
}

/** Kinds of value per operator (mirrors the API's OPERATORS, so the builder works before /config loads). */
export const OPERATOR_KINDS = {
  equals: 'single',
  not_equals: 'single',
  contains: 'single',
  not_contains: 'single',
  in: 'list',
  not_in: 'list',
  gt: 'single',
  lt: 'single',
  between: 'range',
  before: 'single',
  after: 'single',
  in_last_days: 'single',
  not_in_last_days: 'single',
  is_empty: 'none',
  is_not_empty: 'none',
}

const filled = (value) => value !== '' && value !== null && value !== undefined

/** True when a rule has a field, an operator and a value its operator needs. */
export function isComplete(rule) {
  if (!rule.field || !rule.operator) return false
  const kind = OPERATOR_KINDS[rule.operator]
  if (kind === 'none') return true
  if (kind === 'list') return Array.isArray(rule.value) && rule.value.length > 0
  if (kind === 'range') return Array.isArray(rule.value) && rule.value.length === 2 && rule.value.every(filled)
  return filled(rule.value)
}

/**
 * The tree for the API, without ids. With `completeOnly` (live previews while typing), unfinished
 * rules and the groups they leave empty are left out; the root group always stays.
 */
export function toApi(node, { completeOnly = false, root = true } = {}) {
  if (node.type === 'rule') {
    if (completeOnly && !isComplete(node)) return null
    return { type: 'rule', field: node.field, operator: node.operator, value: node.value }
  }
  const children = node.children.map((child) => toApi(child, { completeOnly, root: false })).filter(Boolean)
  if (completeOnly && !root && children.length === 0) return null
  return { type: 'group', op: node.op, children }
}

export function countRules(node) {
  if (node.type === 'rule') return 1
  return node.children.reduce((sum, child) => sum + countRules(child), 0)
}

export function countIncomplete(node) {
  if (node.type === 'rule') return isComplete(node) ? 0 : 1
  return node.children.reduce((sum, child) => sum + countIncomplete(child), 0)
}

/** Replaces the node with `id` by `change(node)` (null removes it). */
export function updateNode(tree, id, change) {
  if (tree.id === id) return change(tree)
  if (tree.type !== 'group') return tree
  return {
    ...tree,
    children: tree.children.map((child) => updateNode(child, id, change)).filter(Boolean),
  }
}

/**
 * The API's error paths ("conditions.children.0.children.2") -> node ids, for showing each error
 * next to its rule. Paths count only the nodes that were sent, so this walks the sent tree.
 */
export function errorsById(tree, details, { completeOnly = false } = {}) {
  const result = {}
  const walk = (node, path) => {
    const own = (details ?? []).filter((detail) => detail.path === path)
    if (own.length) result[node.id] = own.map((detail) => detail.message)
    if (node.type !== 'group') return
    let index = 0
    for (const child of node.children) {
      if (completeOnly && toApi(child, { completeOnly, root: false }) === null) continue
      walk(child, `${path}.children.${index}`)
      index += 1
    }
  }
  walk(tree, 'conditions')
  return result
}

export function depthOf(node) {
  if (node.type !== 'group') return 0
  return 1 + Math.max(0, ...node.children.map(depthOf))
}
