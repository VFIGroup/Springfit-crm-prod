/**
 * Client for the VFI CRM API.
 *
 * - The access token lives only in memory (never localStorage). The refresh token is an
 *   httpOnly cookie the browser sends automatically to /auth/*.
 * - If a call fails because the access token expired, it refreshes once and retries.
 *   Simultaneous refreshes share one request, and other tabs wait their turn (the server treats a
 *   reused refresh token as theft).
 * - Errors are thrown as ApiError with the server's message, code and per-field details.
 *
 *   const { data } = await api.get('/users', { query: { page: 2 } })
 *   await api.post('/users', { name, email })
 */
const API_BASE_URL = import.meta.env.VITE_API_URL ?? '/api/v1'

const SESSION_ENDED_CODES = new Set(['SESSION_REVOKED', 'INVALID_TOKEN', 'AUTH_REQUIRED'])

export class ApiError extends Error {
  constructor(status, body) {
    super(body?.message ?? 'Something went wrong. Please try again.')
    this.name = 'ApiError'
    this.status = status
    this.code = body?.code
    this.details = body?.details ?? []
  }

  /** Validation errors as { fieldName: message } (first problem per field), ready to show under form fields. */
  get fieldErrors() {
    const errors = {}
    for (const { field, message } of this.details) errors[field] ??= message
    return errors
  }
}

let accessToken = null
let refreshInFlight = null
let sessionListener = () => {}

export function setAccessToken(token) {
  accessToken = token
}

/**
 * The auth provider registers here to hear about session changes:
 *   'expired'                  – the user must sign in again
 *   'password-change-required' – the user is on a temporary password
 */
export function onSessionEvent(listener) {
  sessionListener = listener
}

function buildUrl(path, query) {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined && value !== null && value !== '') params.set(key, value)
  }
  const queryString = params.toString()
  return `${API_BASE_URL}${path}${queryString ? `?${queryString}` : ''}`
}

async function send(path, { method = 'GET', body, query, signal, raw = false, headers: extraHeaders } = {}) {
  const headers = { Accept: 'application/json', ...extraHeaders }
  // A Blob (a photo) is sent as raw bytes with its own type; everything else as JSON.
  const isBlob = typeof Blob !== 'undefined' && body instanceof Blob
  if (body !== undefined) headers['Content-Type'] = isBlob ? body.type || 'application/octet-stream' : 'application/json'
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`

  let response
  try {
    response = await fetch(buildUrl(path, query), {
      method,
      headers,
      body: body === undefined || isBlob ? body : JSON.stringify(body),
      credentials: 'include',
      signal,
    })
  } catch (error) {
    if (error.name === 'AbortError') throw error
    throw new ApiError(0, {
      message: "Can't reach the server. Check your connection and try again.",
      code: 'NETWORK_ERROR',
    })
  }

  if (raw && response.ok) return response
  const payload = await response.json().catch(() => null)
  if (!response.ok) throw new ApiError(response.status, payload)
  return payload
}

/**
 * One refresh at a time across all tabs. They share the refresh cookie, and every refresh replaces
 * it: two tabs refreshing at the same moment would both send the old one, which the server takes for
 * a stolen token and ends the session. With the lock, the second tab waits and sends the new cookie.
 * (Browsers without Web Locks, or a page not on https, refresh as before.)
 */
const oneTabAtATime = (refresh) =>
  globalThis.navigator?.locks ? navigator.locks.request('vfi-session-refresh', refresh) : refresh()

/** Gets a fresh access token using the refresh cookie. Returns { user, permissions, accessToken }. */
export function refreshSession() {
  refreshInFlight ??= oneTabAtATime(() => send('/auth/refresh', { method: 'POST' }))
    .then((payload) => {
      accessToken = payload.data.accessToken
      return payload.data
    })
    .finally(() => {
      refreshInFlight = null
    })
  return refreshInFlight
}

async function request(path, options) {
  try {
    return await send(path, options)
  } catch (error) {
    if (!(error instanceof ApiError)) throw error

    if (error.code === 'TOKEN_EXPIRED') {
      try {
        await refreshSession()
      } catch (refreshError) {
        sessionListener('expired')
        throw refreshError
      }
      return send(path, options)
    }
    if (SESSION_ENDED_CODES.has(error.code)) sessionListener('expired')
    if (error.code === 'PASSWORD_CHANGE_REQUIRED') sessionListener('password-change-required')
    throw error
  }
}

/** "leads-2026-12-05.csv" from `Content-Disposition: attachment; filename="…"`. */
function filenameFrom(response, fallback) {
  const match = /filename="([^"]+)"/.exec(response.headers.get('content-disposition') ?? '')
  return match?.[1] ?? fallback
}

/** Each call resolves to the server's JSON body: { success, message, data }. */
export const api = {
  get: (path, options) => request(path, { ...options, method: 'GET' }),
  post: (path, body, options) => request(path, { ...options, method: 'POST', body }),
  patch: (path, body, options) => request(path, { ...options, method: 'PATCH', body }),
  put: (path, body, options) => request(path, { ...options, method: 'PUT', body }),
  delete: (path, options) => request(path, { ...options, method: 'DELETE' }),
  /**
   * Opens a long-lived GET (Server-Sent Events) and returns the raw Response, with the same
   * sign-in handling (an expired token is refreshed first). Read it with response.body.getReader().
   */
  stream: (path, options) => request(path, { ...options, method: 'GET', raw: true }),
  /**
   * POSTs and returns a file instead of JSON (e.g. a CSV export), with the same sign-in handling:
   *   const { blob, filename, headers } = await api.download('/leads/export', body)
   */
  download: async (path, body, options) => {
    const response = await request(path, { ...options, method: 'POST', body, raw: true })
    return { blob: await response.blob(), filename: filenameFrom(response, 'download'), headers: response.headers }
  },
}

/** Hands a downloaded file to the browser's "save" flow. */
export function saveFile(blob, filename) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  // Give the browser a moment to start the download before releasing the memory.
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}
