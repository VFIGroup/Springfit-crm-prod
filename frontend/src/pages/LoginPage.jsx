import { useQuery } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { queryKeys } from '../api/keys'
import { useAuth } from '../auth/useAuth'
import { KeyIcon, LockIcon, MailIcon } from '../components/icons'
import { Alert } from '../components/ui/Alert'
import { Button } from '../components/ui/Button'
import { Input } from '../components/ui/Input'
import { PasswordInput } from '../components/ui/PasswordInput'
import { VfiLogo } from '../components/VfiLogo'
import { api } from '../lib/api'
import { cn } from '../lib/cn'
import { fieldA11y, formErrorsFrom } from '../lib/forms'

// Brand gradients: VFI Group navy (from the logo) into the app's indigo accent.
const GRADIENT = 'bg-linear-to-r from-[#2B3A8C] via-accent to-[#7D7BEA]'
const GRADIENT_SHAPE = 'bg-linear-to-br from-[#7D7BEA] via-accent to-[#2B3A8C]'

// Soft grey pill fields with an icon on the left, like the reference design.
const FIELD =
  'h-14 rounded-2xl border-transparent bg-[#EFEFF3] pl-13 text-[0.9375rem] focus:border-focus focus:ring-focus-ring'
const SUBMIT = cn(
  'h-14 w-full rounded-full text-base font-bold tracking-[0.06em] uppercase shadow-accent hover:brightness-110',
  GRADIENT,
)
const RESEND_AFTER_SECONDS = 30
const NO_ERRORS = { formError: '', fieldErrors: {} }

/** The slanted gradient pills on the left half. Purely decorative. */
function DecorativeShapes() {
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
      {/* Big pill with its pale halo */}
      <div className="absolute top-[5rem] left-[-14rem] h-[26rem] w-[56rem] rotate-45 rounded-full bg-lavender p-7">
        <div className={cn('size-full rounded-full', GRADIENT_SHAPE)} />
      </div>
      {/* Top pill */}
      <div
        className={cn('absolute top-[-3.5rem] left-[10rem] h-[11rem] w-[28rem] rotate-45 rounded-full', GRADIENT_SHAPE)}
      />
      {/* Bottom-left pill */}
      <div
        className={cn('absolute bottom-[2rem] left-[-7rem] h-[8rem] w-[20rem] rotate-45 rounded-full', GRADIENT_SHAPE)}
      />
      {/* Bottom light pill */}
      <div className="absolute bottom-[-9rem] left-[13rem] h-[14rem] w-[34rem] rotate-45 rounded-full bg-linear-to-r from-sky via-lavender to-[#B9B7F5]" />
    </div>
  )
}

/** Visually hidden label + icon + control + error, so the fields look like the design but still read well. */
function IconField({ id, label, icon, error, children }) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <div className="relative">
        <span className="pointer-events-none absolute top-1/2 left-4.5 z-10 -translate-y-1/2 text-[#6E6D7E]">
          {icon}
        </span>
        {children}
      </div>
      {error && (
        <p id={`${id}-error`} className="px-2 text-[0.78125rem] font-medium text-rose-ink">
          {error}
        </p>
      )}
    </div>
  )
}

function RememberMe({ checked, onChange }) {
  return (
    <label className="-my-1 flex min-h-11 cursor-pointer items-center gap-2.5 px-1 text-sm text-ink-2">
      <input type="checkbox" checked={checked} onChange={onChange} className="size-4.5 accent-accent" />
      Keep me signed in on this device
    </label>
  )
}

function EmailField({ id, value, onChange, error, autoFocus }) {
  return (
    <IconField id={id} label="Email" icon={<MailIcon size={20} />} error={error}>
      <Input
        id={id}
        type="email"
        autoComplete="username"
        placeholder="Email"
        value={value}
        onChange={onChange}
        required
        autoFocus={autoFocus}
        className={FIELD}
        {...fieldA11y(id, error)}
      />
    </IconField>
  )
}

/** Email + password (the usual way). */
function PasswordForm({ email, setEmail }) {
  const { login } = useAuth()
  const [values, setValues] = useState({ password: '', remember: false })
  const [errors, setErrors] = useState(NO_ERRORS)
  const [submitting, setSubmitting] = useState(false)

  const update = (field) => (event) => {
    const value = event.target.type === 'checkbox' ? event.target.checked : event.target.value
    setValues((current) => ({ ...current, [field]: value }))
  }

  async function handleSubmit(event) {
    event.preventDefault()
    setSubmitting(true)
    setErrors(NO_ERRORS)
    try {
      // On success the route guard takes the user on (to their page, or to set their password).
      await login({ email, ...values })
    } catch (error) {
      setErrors(formErrorsFrom(error))
      setSubmitting(false)
    }
  }

  const { formError, fieldErrors } = errors
  return (
    <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-4.5">
      {formError && <Alert>{formError}</Alert>}
      <EmailField id="login-email" value={email} onChange={(event) => setEmail(event.target.value)} error={fieldErrors.email} />
      <IconField id="login-password" label="Password" icon={<LockIcon size={20} />} error={fieldErrors.password}>
        <PasswordInput
          id="login-password"
          autoComplete="current-password"
          placeholder="Password"
          value={values.password}
          onChange={update('password')}
          required
          className={cn(FIELD, 'pr-13')}
          {...fieldA11y('login-password', fieldErrors.password)}
        />
      </IconField>
      <RememberMe checked={values.remember} onChange={update('remember')} />
      <Button type="submit" size="lg" loading={submitting} className={SUBMIT}>
        {submitting ? 'Signing in…' : 'Login'}
      </Button>
      <Link
        to="/forgot-password"
        className="self-center rounded-md px-2 py-1 text-sm text-muted transition-colors hover:text-accent-ink"
      >
        Forgot password?
      </Link>
    </form>
  )
}

/** Email → 6-digit code from the inbox → signed in. No password needed. */
function CodeForm({ email, setEmail }) {
  const { loginWithCode } = useAuth()
  const [step, setStep] = useState('email') // 'email' | 'code'
  const [code, setCode] = useState('')
  const [remember, setRemember] = useState(false)
  const [errors, setErrors] = useState(NO_ERRORS)
  const [busy, setBusy] = useState(false)
  const [resendIn, setResendIn] = useState(0)
  const [notice, setNotice] = useState('')
  const lastTried = useRef('')

  useEffect(() => {
    if (resendIn <= 0) return undefined
    const timer = setTimeout(() => setResendIn((left) => left - 1), 1000)
    return () => clearTimeout(timer)
  }, [resendIn])

  async function sendCode({ again = false } = {}) {
    setBusy(true)
    setErrors(NO_ERRORS)
    try {
      await api.post('/auth/login/code', { email: email.trim() })
      setStep('code')
      setCode('')
      lastTried.current = ''
      setResendIn(RESEND_AFTER_SECONDS)
      setNotice(again ? 'We sent a new code. Only the newest one works.' : '')
    } catch (error) {
      setErrors(formErrorsFrom(error))
    } finally {
      setBusy(false)
    }
  }

  async function signIn(value = code) {
    if (!/^\d{6}$/.test(value)) {
      setErrors({ formError: '', fieldErrors: { code: 'Enter the 6-digit code from the email.' } })
      return
    }
    lastTried.current = value
    setBusy(true)
    setErrors(NO_ERRORS)
    try {
      await loginWithCode({ email: email.trim(), code: value, remember })
    } catch (error) {
      setErrors(error.code === 'INVALID_LOGIN_CODE' ? { formError: '', fieldErrors: { code: error.message } } : formErrorsFrom(error))
      setBusy(false)
    }
  }

  function typeCode(event) {
    const digits = event.target.value.replace(/\D/g, '').slice(0, 6)
    setCode(digits)
    if (fieldErrors.code) setErrors(NO_ERRORS)
    // Sign in as soon as all six digits are there (pasted or typed), once per code.
    if (digits.length === 6 && digits !== lastTried.current && !busy) signIn(digits)
  }

  const { formError, fieldErrors } = errors

  if (step === 'email') {
    return (
      <form
        onSubmit={(event) => {
          event.preventDefault()
          sendCode()
        }}
        noValidate
        className="flex flex-col gap-4.5"
      >
        {formError && <Alert>{formError}</Alert>}
        <EmailField
          id="code-email"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          error={fieldErrors.email}
          autoFocus
        />
        <Button type="submit" size="lg" loading={busy} className={SUBMIT}>
          {busy ? 'Sending…' : 'Email me a code'}
        </Button>
      </form>
    )
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        signIn()
      }}
      noValidate
      className="flex flex-col gap-4.5"
    >
      <p className="rounded-2xl bg-page px-4 py-3 text-[0.84375rem] leading-relaxed text-ink-2">
        If <span className="font-semibold text-ink">{email.trim()}</span> has an account, a 6-digit code is on its
        way. It works once, for 10 minutes. Check spam if it isn’t there in a minute.
      </p>
      {notice && !formError && <Alert tone="info">{notice}</Alert>}
      {formError && <Alert>{formError}</Alert>}
      <IconField id="login-code" label="6-digit code" icon={<KeyIcon size={20} />} error={fieldErrors.code}>
        <Input
          id="login-code"
          inputMode="numeric"
          autoComplete="one-time-code"
          placeholder="6-digit code"
          value={code}
          onChange={typeCode}
          maxLength={6}
          autoFocus
          className={cn(FIELD, 'font-semibold tracking-[0.4em] tabular-nums placeholder:font-normal placeholder:tracking-normal')}
          {...fieldA11y('login-code', fieldErrors.code)}
        />
      </IconField>
      <RememberMe checked={remember} onChange={(event) => setRemember(event.target.checked)} />
      <Button type="submit" size="lg" loading={busy} className={SUBMIT}>
        {busy ? 'Signing in…' : 'Sign in'}
      </Button>
      <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-sm">
        <button
          type="button"
          onClick={() => sendCode({ again: true })}
          disabled={resendIn > 0 || busy}
          className="rounded-md px-2 py-1 text-muted transition-colors enabled:hover:text-accent-ink disabled:cursor-not-allowed disabled:opacity-60"
        >
          {resendIn > 0 ? `Send a new code in ${resendIn}s` : 'Send a new code'}
        </button>
        <button
          type="button"
          onClick={() => {
            setStep('email')
            setErrors(NO_ERRORS)
            setNotice('')
          }}
          className="rounded-md px-2 py-1 text-muted transition-colors hover:text-accent-ink"
        >
          Use a different email
        </button>
      </div>
    </form>
  )
}

export function LoginPage() {
  const [mode, setMode] = useState('password') // 'password' | 'code'
  const [email, setEmail] = useState('')
  const options = useQuery({
    queryKey: queryKeys.authOptions,
    queryFn: ({ signal }) => api.get('/auth/options', { signal }).then((res) => res.data),
    staleTime: 5 * 60 * 1000,
  })
  const codeOffered = options.data?.emailSignIn === true
  const byCode = mode === 'code' && codeOffered

  return (
    // Always the Light theme: the brand artwork is drawn for it.
    <div data-theme="light" data-mode="light" className="flex min-h-screen bg-page p-3 sm:p-4">
      <title>VFI CRM · Sign in</title>

      <div className="relative grid w-full grid-cols-1 overflow-hidden rounded-panel bg-surface shadow-card lg:grid-cols-[1fr_minmax(28rem,0.9fr)]">
        {/* Left: decorative shapes (desktop only) */}
        <div className="relative hidden min-h-[36rem] lg:block">
          <DecorativeShapes />
        </div>

        {/* Small screens: a single soft blob in the corner */}
        <div
          aria-hidden="true"
          className={cn(
            'pointer-events-none absolute -top-14 -right-24 h-28 w-72 rotate-45 rounded-full opacity-80 lg:hidden',
            GRADIENT_SHAPE,
          )}
        />

        {/* Right: the form */}
        <div className="relative flex min-w-0 flex-col px-6 py-8 sm:px-10">
          <VfiLogo className="h-14 text-[1.3rem] lg:self-end" />

          <div className="flex flex-1 items-center justify-center py-10">
            <div className="flex w-full max-w-100 flex-col gap-4.5">
              <div className="mb-3 flex flex-col items-center gap-2 text-center">
                <h1 className="text-[2rem] font-bold tracking-tight text-ink">User Login</h1>
                <p className="text-[0.90625rem] leading-[1.55] text-muted">
                  {byCode
                    ? 'We’ll email you a 6-digit code. No password needed.'
                    : 'Use the email and password your admin gave you.'}
                </p>
              </div>

              {byCode ? <CodeForm email={email} setEmail={setEmail} /> : <PasswordForm email={email} setEmail={setEmail} />}

              {codeOffered && (
                <>
                  <div className="flex items-center gap-3 text-[0.78125rem] text-muted">
                    <span className="h-px flex-1 bg-line" />
                    or
                    <span className="h-px flex-1 bg-line" />
                  </div>
                  <Button
                    variant="secondary"
                    size="lg"
                    onClick={() => setMode(byCode ? 'password' : 'code')}
                    className="w-full rounded-full text-[0.90625rem]"
                  >
                    {byCode ? <LockIcon size={18} /> : <MailIcon size={18} />}
                    {byCode ? 'Sign in with password' : 'Sign in with an email code'}
                  </Button>
                </>
              )}
            </div>
          </div>

          <p className="text-center text-sm text-muted">
            Need an account? Ask your admin to add you. <span aria-hidden="true">→</span>
          </p>
        </div>
      </div>
    </div>
  )
}
