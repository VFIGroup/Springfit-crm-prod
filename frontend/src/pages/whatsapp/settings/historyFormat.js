/** Words and tones for imported ConvertWay chats (docs/whatsapp-history.md). */
export const number = (value) => Number(value ?? 0).toLocaleString('en-IN')

export const IMPORT_STATUS = {
  uploading: { label: 'Uploading', tone: 'sky' },
  checking: { label: 'Dry run', tone: 'sky' },
  needs_settings: { label: 'Needs an answer', tone: 'sun' },
  ready: { label: 'Ready to import', tone: 'lavender' },
  importing: { label: 'Importing', tone: 'sky' },
  stopped: { label: 'Stopped', tone: 'sun' },
  completed: { label: 'Imported', tone: 'mint' },
  rolling_back: { label: 'Rolling back', tone: 'sun' },
  rolled_back: { label: 'Rolled back', tone: 'neutral' },
  failed: { label: 'Failed', tone: 'rose' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
}

/** `flow` in the CRM, `custom_flow` in the file. */
export const CATEGORY_LABEL = { chat: 'Chat', campaign: 'Campaign', flow: 'Automation', custom_flow: 'Automation', bot: 'Chatbot', chat_bot: 'Chatbot' }

/** ConvertWay's own names, for the counts per kind. */
export const ROW_KIND = {
  whatsapp_chat_incoming: 'From customers',
  whatsapp_chat_outgoing: 'Replies by staff',
  campaign: 'Campaigns',
  custom_flow: 'Automations',
  chat_bot: 'Chatbot',
}

export const FILE_LABEL = { image: 'Photo', video: 'Video', audio: 'Audio', document: 'Document' }

export const TIMEZONES = [
  { key: 'Asia/Kolkata', label: 'India time' },
  { key: 'UTC', label: 'UTC (5½ hours behind India)' },
]
export const DATE_ORDERS = [
  { key: 'auto', label: 'Work it out from the file' },
  { key: 'day_first', label: 'Day first (31/12/2026)' },
  { key: 'month_first', label: 'Month first (12/31/2026)' },
]
