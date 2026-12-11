import { useState } from 'react'
import { useSearchParams } from 'react-router'
import { Alert } from '../components/ui/Alert'
import { ButtonLink } from '../components/ui/ButtonLink'
import { Button } from '../components/ui/Button'
import { FormField } from '../components/ui/FormField'
import { PasswordInput } from '../components/ui/PasswordInput'
import { AuthLayout } from '../layouts/AuthLayout'
import { api } from '../lib/api'
import { fieldA11y, formErrorsFrom } from '../lib/forms'

const PASSWORD_RULES = 'At least 8 characters, with at least one letter and one number.'

/**
 * Opened from an email: the welcome email's "Set your password" (…&welcome=1) or a
 * "forgot password" reset. The link works once; afterwards they sign in as usual.
 */
export function ResetPasswordPage() {
  const [params] = useSearchParams()
  const token = params.get('token') ?? ''
  const welcome = params.get('welcome') === '1'

  const [values, setValues] = useState({ password: '', confirm: '' })
  const [errors, setErrors] = useState({ formError: '', fieldErrors: {} })
  const [submitting, setSubmitting] = useState(false)
  const [done, setDone] = useState(false)
  const update = (field) => (event) => setValues((current) => ({ ...current, [field]: event.target.value }))

  async function handleSubmit(event) {
    event.preventDefault()
    if (values.password !== values.confirm) {
      setErrors({ formError: '', fieldErrors: { confirm: "The passwords don't match." } })
      return
    }
    setSubmitting(true)
    setErrors({ formError: '', fieldErrors: {} })
    try {
      await api.post('/auth/reset-password', { token, password: values.password })
      setDone(true)
    } catch (error) {
      setErrors(formErrorsFrom(error))
    } finally {
      setSubmitting(false)
    }
  }

  const heading = welcome ? 'Set your password' : 'Choose a new password'
  const { formError, fieldErrors } = errors

  return (
    <AuthLayout
      title={`VFI CRM · ${heading}`}
      headline={welcome ? 'Welcome to VFI CRM.' : 'Back in, in a minute.'}
      description={
        welcome
          ? 'Choose a password that only you know. Nobody at VFI will ever ask you for it.'
          : "Choose a strong password you don't use anywhere else. Every device signed in to your account will be signed out."
      }
    >
      <div className="flex w-full max-w-100 flex-col gap-5.5">
        {done ? (
          <>
            <div className="flex flex-col gap-2">
              <h1 className="text-3xl font-bold tracking-tight">Password saved</h1>
              <p className="text-[0.90625rem] leading-[1.55] text-muted">
                You can now sign in with your email and the password you just chose.
              </p>
            </div>
            <ButtonLink to="/login" size="lg" className="w-full font-bold">
              Sign in
            </ButtonLink>
          </>
        ) : !token ? (
          <>
            <div className="flex flex-col gap-2">
              <h1 className="text-3xl font-bold tracking-tight">This link is incomplete</h1>
              <p className="text-[0.90625rem] leading-[1.55] text-muted">
                Open the link from your email again, or ask for a new one.
              </p>
            </div>
            <ButtonLink to="/forgot-password" size="lg" className="w-full font-bold">
              Get a new link
            </ButtonLink>
          </>
        ) : (
          <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-5.5">
            <h1 className="text-3xl font-bold tracking-tight">{heading}</h1>

            {formError && (
              <Alert>
                {formError}
                {/expired|invalid/i.test(formError) && (
                  <>
                    {' '}
                    <a href="/forgot-password" className="font-semibold underline">
                      Get a new link
                    </a>
                  </>
                )}
              </Alert>
            )}

            <FormField id="new-password" label="New password" error={fieldErrors.password} hint={PASSWORD_RULES}>
              <PasswordInput
                id="new-password"
                autoComplete="new-password"
                value={values.password}
                onChange={update('password')}
                required
                autoFocus
                {...fieldA11y('new-password', fieldErrors.password, { hasHint: true })}
              />
            </FormField>

            <FormField id="confirm-password" label="Confirm password" error={fieldErrors.confirm}>
              <PasswordInput
                id="confirm-password"
                autoComplete="new-password"
                value={values.confirm}
                onChange={update('confirm')}
                required
                {...fieldA11y('confirm-password', fieldErrors.confirm)}
              />
            </FormField>

            <Button type="submit" size="lg" loading={submitting} className="w-full font-bold">
              {submitting ? 'Saving…' : 'Save password'}
            </Button>
            <ButtonLink to="/login" variant="ghost" size="lg" className="w-full">
              Back to sign in
            </ButtonLink>
          </form>
        )}
      </div>
    </AuthLayout>
  )
}
