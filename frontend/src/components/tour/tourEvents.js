/** "Take the tour" on the Help page opens the tour that AppLayout mounts. */
const EVENT = 'vfi-open-tour'

export const openTour = () => window.dispatchEvent(new Event(EVENT))

export function onOpenTour(handler) {
  window.addEventListener(EVENT, handler)
  return () => window.removeEventListener(EVENT, handler)
}
