/** Feedback types and statuses (mirror backend/src/modules/help/help.model.js). */
export const FEEDBACK_TYPES = [
  { key: 'suggestion', label: 'Suggestion' },
  { key: 'improvement', label: 'Improvement' },
  { key: 'problem', label: 'Problem' },
  { key: 'other', label: 'Other' },
]

export const FEEDBACK_STATUS = {
  new: { label: 'New', tone: 'sky' },
  seen: { label: 'Seen', tone: 'neutral' },
  planned: { label: 'Planned', tone: 'lavender' },
  done: { label: 'Done', tone: 'mint' },
  not_now: { label: 'Not now', tone: 'neutral' },
}

export const FEEDBACK_STATUS_ORDER = ['new', 'seen', 'planned', 'done', 'not_now']
