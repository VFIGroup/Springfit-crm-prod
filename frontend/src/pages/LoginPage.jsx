import { useState } from 'react'
import { useAuth } from '../auth/useAuth'
import { MobileIcon } from '../components/icons'
import { LiveDot } from '../components/LiveDot'
import { Alert } from '../components/ui/Alert'
import { Button } from '../components/ui/Button'
import { FormField } from '../components/ui/FormField'
import { Input } from '../components/ui/Input'
import { PasswordInput } from '../components/ui/PasswordInput'
import { Pill } from '../components/ui/Pill'
import { TextLink } from '../components/ui/TextLink'
import { SOURCE_TONE } from '../constants/tones'
import { AuthLayout } from '../layouts/AuthLayout'
import { fieldA11y, formErrorsFrom } from '../lib/forms'
import { liveLeadFeed } from '../mocks/auth'

// Each card sits a little further right than the one above it.
const FEED_INDENT = ['', 'ml-7', 'ml-14']

function LiveLeadCard({ lead, index }) {
  return (
    <div
      className={`flex items-center gap-3.5 rounded-[18px] bg-surface px-4 py-3.5 shadow-card ${FEED_INDENT[index] ?? ''}`}
    >
      <Pill tone={SOURCE_TONE[lead.source]} size="sm" className="flex-none">
        {lead.source}
      </Pill>
      <div className="flex min-w-0 flex-1 flex-col gap-0.75">
        <span className="text-sm font-semibold">{lead.title}</span>
        <span className="text-[0.78125rem] text-muted">{lead.meta}</span>
      </div>
      <LiveDot />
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
    <AuthLayout
      title="VFI CRM · Sign in"
      headline="Every lead, one place."
      description="Enquiries for Springfit, Serta and Simmons Beautyrest from Meta, Google and the brand websites arrive here the moment they are submitted, so the right person calls back first."
      aside={
        <div aria-hidden="true" className="contents">
          {liveLeadFeed.map((lead, index) => (
            <LiveLeadCard key={lead.title} lead={lead} index={index} />
          ))}
        </div>
      }
    >
      <form onSubmit={handleSubmit} noValidate className="flex w-full max-w-100 flex-col gap-5.5">
        <div className="flex flex-col gap-2">
          <h1 className="text-3xl font-bold tracking-tight">Sign in</h1>
          <p className="text-[0.90625rem] leading-[1.55] text-muted">
            Welcome back. Use the email and password your admin gave you.
          </p>
        </div>

        {formError && <Alert>{formError}</Alert>}

        <FormField id="login-email" label="Email" error={fieldErrors.email}>
          <Input
            id="login-email"
            type="email"
            autoComplete="username"
            placeholder="name@company.com"
            value={values.email}
            onChange={update('email')}
            required
            {...fieldA11y('login-email', fieldErrors.email)}
          />
        </FormField>

        <FormField
          id="login-password"
          label="Password"
          error={fieldErrors.password}
          labelAside={
            <TextLink to="/forgot-password" className="text-[0.8125rem]">
              Forgot password?
            </TextLink>
          }
        >
          <PasswordInput
            id="login-password"
            autoComplete="current-password"
            placeholder="Enter your password"
            value={values.password}
            onChange={update('password')}
            required
            {...fieldA11y('login-password', fieldErrors.password)}
          />
        </FormField>

        <label className="-my-2 flex min-h-11 cursor-pointer items-center gap-2.5 text-sm text-ink-2">
          <input
            type="checkbox"
            checked={values.remember}
            onChange={update('remember')}
            className="size-4.5 accent-accent"
          />
          Keep me signed in on this device
        </label>

        <Button type="submit" size="lg" loading={submitting} className="w-full font-bold">
          {submitting ? 'Signing in…' : 'Sign in'}
        </Button>

        <div className="flex items-center gap-3 text-[0.78125rem] text-muted">
          <span className="h-px flex-1 bg-line" />
          or
          <span className="h-px flex-1 bg-line" />
        </div>

        <Button variant="secondary" size="lg" disabled className="w-full text-[0.90625rem]">
          <MobileIcon size={18} />
          Sign in with mobile OTP
          <Pill tone="sun" size="sm">
            Coming soon
          </Pill>
        </Button>

        <p className="text-center text-sm text-muted">
          Need an account? Ask your admin to add you.
        </p>
      </form>
    </AuthLayout>
  )
}
