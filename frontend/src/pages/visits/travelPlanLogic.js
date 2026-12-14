/**
 * Travel plan page logic, kept apart from the screens: what each stop in an uploaded plan will
 * become with the manager's current choices, the totals, and the body sent to the server.
 *
 * The server's check gives plans (days -> stops) and shops (one per name and city). The manager
 * decides each shop: decisions[shopKey] = a dealer id | 'new' (not a dealer: visit the store as
 * written, nothing is added to Dealers) | 'skip' | '' (not decided).
 * The server checks everything again when scheduling (scope, days, duplicates).
 */

export const NEW = 'new'
export const SKIP = 'skip'

/**
 * The first choice for each shop: matched -> that dealer; anything else (including a name that only
 * looks like a dealer) -> the store as written in the sheet. The manager may link it to a dealer.
 */
export function initialDecision(shop) {
  if (shop.kind === 'matched' && shop.dealer) return shop.dealer.id
  return NEW
}

/** Keeps choices already made for shops that are still there; new shops get their first choice. */
export function mergeDecisions(previous, shops) {
  return Object.fromEntries(shops.map((shop) => [shop.key, previous[shop.key] ?? initialDecision(shop)]))
}

const SKIP_REASONS = {
  not_a_shop: 'Not a shop',
  repeat: 'Same shop twice that day',
  past: 'Day has passed',
  too_far: 'More than 90 days ahead',
  bad_date: 'Date not readable',
  skip: 'You chose not to schedule it',
  inactive: 'Dealer is marked inactive',
  booked: 'Already scheduled that day',
}

/**
 * What one stop becomes:
 *   { state: 'visit', dealer } a dealer | { state: 'new' } a store that isn't a dealer |
 *   { state: 'undecided' } | { state: 'skipped', reason }
 */
export function stopOutcome(stop, day, { decisions, dealerById, booked }) {
  const skipped = (key) => ({ state: 'skipped', reason: SKIP_REASONS[key] })
  if (day.off || stop.skip === 'not_a_shop') return skipped('not_a_shop')
  if (day.when) return skipped(day.when)
  if (stop.skip) return skipped(stop.skip)
  const decision = decisions[stop.shop] ?? ''
  if (!decision) return { state: 'undecided' }
  if (decision === SKIP) return skipped('skip')
  if (decision === NEW) return booked.has(`store:${stop.shop}|${day.date}`) ? skipped('booked') : { state: 'new' }
  const dealer = dealerById.get(decision)
  if (dealer?.status === 'inactive') return skipped('inactive')
  if (booked.has(`${decision}|${day.date}`)) return skipped('booked')
  return { state: 'visit', dealer }
}

/**
 * Walks a plan with the current choices: the visits to send and the counts shown on the page.
 * Two names chosen as the same shop on the same day make one visit.
 */
export function walkPlan(plan, context) {
  const booked = new Set(plan.booked)
  const visits = []
  const counts = { visits: 0, undecided: new Set(), newStores: new Set(), skipped: 0, past: 0, workDays: 0 }
  for (const day of plan.days) {
    if (day.off) continue
    if (day.when === 'past') {
      counts.past += 1
      continue
    }
    const seen = new Set()
    let any = false
    day.stops.forEach((stop, order) => {
      const outcome = stopOutcome(stop, day, { ...context, booked })
      if (outcome.state === 'undecided') counts.undecided.add(stop.shop)
      if (outcome.state === 'skipped') counts.skipped += stop.skip === 'not_a_shop' ? 0 : 1
      if (outcome.state !== 'visit' && outcome.state !== 'new') return
      const target = outcome.state === 'new' ? `new:${stop.shop}` : outcome.dealer?.id ?? context.decisions[stop.shop]
      if (seen.has(target)) {
        counts.skipped += 1
        return
      }
      seen.add(target)
      if (outcome.state === 'new') counts.newStores.add(stop.shop)
      any = true
      visits.push({
        date: day.date,
        shop: stop.shop,
        name: outcome.state === 'new' ? stop.name : undefined, // a store keeps its name as written
        purpose: stop.purpose,
        note: stop.note || undefined,
        order,
      })
    })
    if (any) counts.workDays += 1
  }
  counts.visits = visits.length
  return { visits, counts }
}

/** The body for POST /visits/travel-plans. */
export function scheduleBody(plans, shops, decisions, walked) {
  const used = new Set()
  const out = []
  for (const plan of plans) {
    const { visits } = walked.get(plan.key)
    if (!plan.person || visits.length === 0) continue
    for (const visit of visits) used.add(visit.shop)
    out.push({ assignedTo: plan.person.id, fileName: plan.fileName, sheet: plan.sheet || undefined, visits })
  }
  const byKey = new Map(shops.map((shop) => [shop.key, shop]))
  const chosen = {}
  for (const key of used) {
    const decision = decisions[key]
    const shop = byKey.get(key)
    chosen[key] = decision === NEW ? { store: { name: shop.name, city: shop.city, state: shop.state } } : { dealerId: decision }
  }
  return { plans: out, shops: chosen }
}
