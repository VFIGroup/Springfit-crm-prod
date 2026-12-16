/**
 * Which WhatsApp chats are on screen right now (inbox or lead drawer), so that:
 *   - a new message in an open chat is marked read straight away (no unread count, no badge),
 *   - no "new WhatsApp message" pop-up appears for a chat you're already looking at.
 * Counted per lead, because the same chat can be open twice (inbox + its lead drawer).
 */
const open = new Map()

export function chatOpened(leadId) {
  open.set(leadId, (open.get(leadId) ?? 0) + 1)
}

export function chatClosed(leadId) {
  const count = (open.get(leadId) ?? 0) - 1
  if (count > 0) open.set(leadId, count)
  else open.delete(leadId)
}

export const isChatOpen = (leadId) => Boolean(leadId) && open.has(String(leadId))
