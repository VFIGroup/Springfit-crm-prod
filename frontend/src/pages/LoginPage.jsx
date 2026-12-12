import { useState } from 'react'
import { Link } from 'react-router'
import { useAuth } from '../auth/useAuth'
import { LockIcon, MailIcon, MobileIcon } from '../components/icons'
import { Alert } from '../components/ui/Alert'
import { Button } from '../components/ui/Button'
import { Input } from '../components/ui/Input'
import { PasswordInput } from '../components/ui/PasswordInput'
import { Pill } from '../components/ui/Pill'
import { VfiLogo } from '../components/VfiLogo'
import { cn } from '../lib/cn'
import { fieldA11y, formErrorsFrom } from '../lib/forms'

// Brand gradients: VFI Group navy (from the logo) into the app's indigo accent.
const GRADIENT = 'bg-linear-to-r from-[#2B3A8C] via-accent to-[#7D7BEA]'
const GRADIENT_SHAPE = 'bg-linear-to-br from-[#7D7BEA] via-accent to-[#2B3A8C]'

// Soft grey pill fields with an icon on the left, like the reference design.
const FIELD =
  'h-14 rounded-2xl border-transparent bg-[#EFEFF3] pl-13 text-[0.9375rem] focus:border-focus focus:ring-focus-ring'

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

export function LoginPage() {
  const { login } = useAuth()
  const [values, setValues] = useState({ email: '', password: '', remember: false })
  const [errors, setErrors] = useState({ formError: '', fieldErrors: {} })
  const [submitting, setSubmitting] = useState(false)

  const update = (field) => (event) => {
    const value = event.target.type === 'checkbox' ? event.target.checked : event.target.value
    setValues((current) => ({ ...current, [field]: value }))
  }

  async function handleSubmit(event) {
    event.preventDefault()
    setSubmitting(true)
    setErrors({ formError: '', fieldErrors: {} })
    try {
      // On success the route guard takes the user on (to their page, or to set their password).
      await login(values)
    } catch (error) {
      setErrors(formErrorsFrom(error))
      setSubmitting(false)
    }
  }

  const { formError, fieldErrors } = errors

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
            <form onSubmit={handleSubmit} noValidate className="flex w-full max-w-100 flex-col gap-4.5">
              <div className="mb-3 flex flex-col items-center gap-2 text-center">
                <h1 className="text-[2rem] font-bold tracking-tight text-ink">User Login</h1>
                <p className="text-[0.90625rem] leading-[1.55] text-muted">
                  Use the email and password your admin gave you.
                </p>
              </div>

              {formError && <Alert>{formError}</Alert>}

              <IconField id="login-email" label="Email" icon={<MailIcon size={20} />} error={fieldErrors.email}>
                <Input
                  id="login-email"
                  type="email"
                  autoComplete="username"
                  placeholder="Email"
                  value={values.email}
                  onChange={update('email')}
                  required
                  className={FIELD}
                  {...fieldA11y('login-email', fieldErrors.email)}
                />
              </IconField>

              <IconField
                id="login-password"
                label="Password"
                icon={<LockIcon size={20} />}
                error={fieldErrors.password}
              >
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

              <label className="-my-1 flex min-h-11 cursor-pointer items-center gap-2.5 px-1 text-sm text-ink-2">
                <input
                  type="checkbox"
                  checked={values.remember}
                  onChange={update('remember')}
                  className="size-4.5 accent-accent"
                />
                Keep me signed in on this device
              </label>

              <Button
                type="submit"
                size="lg"
                loading={submitting}
                className={cn(
                  'h-14 w-full rounded-full text-base font-bold tracking-[0.06em] uppercase shadow-accent hover:brightness-110',
                  GRADIENT,
                )}
              >
                {submitting ? 'Signing in…' : 'Login'}
              </Button>

              <Link
                to="/forgot-password"
                className="self-center rounded-md px-2 py-1 text-sm text-muted transition-colors hover:text-accent-ink"
              >
                Forgot password?
              </Link>

              <div className="flex items-center gap-3 text-[0.78125rem] text-muted">
                <span className="h-px flex-1 bg-line" />
                or
                <span className="h-px flex-1 bg-line" />
              </div>

              <Button variant="secondary" size="lg" disabled className="w-full rounded-full text-[0.90625rem]">
                <MobileIcon size={18} />
                Sign in with mobile OTP
                <Pill tone="sun" size="sm">
                  Coming soon
                </Pill>
              </Button>
            </form>
          </div>

          <p className="text-center text-sm text-muted">
            Need an account? Ask your admin to add you. <span aria-hidden="true">→</span>
          </p>
        </div>
      </div>
    </div>
  )
}
