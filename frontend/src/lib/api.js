/**
 * Client for the VFI CRM API.
 *
 * - The access token lives only in memory (never localStorage). The refresh token is an
 *   httpOnly cookie the browser sends automatically to /auth/*.
 * - If a call fails because the access token expired, it refreshes once and retries.
 *   Simultaneous refreshes share one request (the server treats a reused refresh token as theft).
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

async function send(path, { method = 'GET', body, query, signal } = {}) {
  const headers = { Accept: 'application/json' }
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`

  let response
  try {
    response = await fetch(buildUrl(path, query), {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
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

  const payload = await response.json().catch(() => null)
  if (!response.ok) throw new ApiError(response.status, payload)
  return payload
}

/** Gets a fresh access token using the refresh cookie. Returns { user, permissions, accessToken }. */
export function refreshSession() {
  refreshInFlight ??= send('/auth/refresh', { method: 'POST' })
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

/** Each call resolves to the server's JSON body: { success, message, data }. */
export const api = {
  get: (path, options) => request(path, { ...options, method: 'GET' }),
  post: (path, body, options) => request(path, { ...options, method: 'POST', body }),
  patch: (path, body, options) => request(path, { ...options, method: 'PATCH', body }),
  delete: (path, options) => request(path, { ...options, method: 'DELETE' }),
}
