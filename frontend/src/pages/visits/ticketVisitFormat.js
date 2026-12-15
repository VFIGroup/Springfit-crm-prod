/** Words for ticket visits (inspections at a customer's home), shared by the field app and tickets. */

export const INSPECTION_OUTCOMES = [
  { key: 'confirmed', label: 'Issue confirmed', hint: 'The problem is there, as described', tone: 'rose' },
  { key: 'not_found', label: 'No issue found', hint: 'Nothing wrong that the warranty covers', tone: 'mint' },
  { key: 'not_available', label: 'Customer not available', hint: 'Nobody home, or they asked to come later', tone: 'sun' },
  { key: 'other', label: 'Other', hint: 'Explain in your findings', tone: 'neutral' },
]
export const outcomeInfo = (key) => INSPECTION_OUTCOMES.find((outcome) => outcome.key === key) ?? { label: key, tone: 'neutral' }

export const TICKET_VISIT_STATUS = {
  planned: { label: 'Planned', tone: 'sky' },
  in_progress: { label: 'At the customer', tone: 'sun' },
  completed: { label: 'Done', tone: 'mint' },
  missed: { label: 'Missed', tone: 'rose' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
}

/** One line per ticket update shown to the executive. */
export const UPDATE_LABELS = {
  ticket_created: 'Ticket logged',
  ticket_assigned: 'Ticket reassigned',
  ticket_taken: 'Taken from the queue',
  ticket_updated: 'Details changed',
  ticket_note: 'Note',
  ticket_call: 'Call with the customer',
  ticket_waiting: 'Put on hold',
  ticket_resumed: 'Back in progress',
  ticket_escalated: 'Overdue',
  ticket_closed: 'Closed',
  ticket_reopened: 'Reopened',
  ticket_attachment: 'Files added',
  visit_scheduled: 'Visit planned',
  visit_changed: 'Visit moved',
  visit_cancelled: 'Visit cancelled',
  visit_checked_in: 'Checked in at the customer',
  visit_reported: 'Visit report sent',
  visit_missed: 'Visit missed',
  email_sent: 'Email to the customer',
}
