import { useEffect, useId, useState } from 'react'
import { useNavigate } from 'react-router'
import { useOrbiStatus } from '../api/orbi'
import { useAuth } from '../auth/useAuth'
import { P } from '../constants/permissions'
import { cn } from '../lib/cn'
import { formatRelativeTime } from '../lib/format'
import { focusRing } from '../lib/styles'
import { useConfirm } from './confirm/useConfirm'
import { OrbiWakeSetting } from './orbi/OrbiWakeSetting'
import { canUseHeyOrbi } from './orbi/wakeStore'
import { ProfilePhotoAvatar } from './ProfilePhoto'
import { useProfilePhoto } from './useProfilePhoto'
import { SYSTEM_THEME, THEMES } from '../theme/themes'
import { useTheme } from '../theme/useTheme'
import { ChartIcon, CheckIcon, ChevronRightIcon, KeyIcon, LockIcon, LogoutIcon, MailIcon, ShieldIcon } from './icons'
import { useToast } from './toast/useToast'
import { Alert } from './ui/Alert'
import { Button } from './ui/Button'
import { Eyebrow } from './ui/Card'
import { Dialog } from './ui/Dialog'
import { FormField } from './ui/FormField'
import { Input } from './ui/Input'
import { Pill } from './ui/Pill'

/**
 * The 10 digits of an Indian mobile from whatever was typed or pasted ("+91 98100-12345",
 * "09810012345"…). Capped at 10 digits.
 */
function mobileDigits(value = '') {
  const digits = String(value).replace(/\D/g, '')
  if (digits.length >= 12 && digits.startsWith('91')) return digits.slice(2, 12)
  if (digits.length === 11 && digits.startsWith('0')) return digits.slice(1)
  return digits.slice(0, 10)
}

/** Same rule as the API (mobileField in user.validation.js). */
function mobileProblem(digits) {
  if (digits.length === 0) return 'Enter your mobile number. To remove it, ask an admin.'
  if (!/^[6-9]/.test(digits)) return 'Indian mobile numbers start with 6, 7, 8 or 9.'
  if (digits.length !== 10) return `Enter all 10 digits (${digits.length} so far).`
  return null
}

const formatMobile = (digits) => `+91 ${digits.slice(0, 5)} ${digits.slice(5)}`

/** "+91" fixed in front, digits only, at most 10. */
function MobileInput({ id, value, onChange, invalid }) {
  return (
    <div
      className={cn(
        'flex h-12.5 w-full items-center rounded-control border border-field-line bg-field transition-colors',
        'focus-within:border-focus focus-within:bg-surface focus-within:ring-3 focus-within:ring-focus-ring',
        invalid && 'border-rose-ink focus-within:border-rose-ink focus-within:ring-rose',
      )}
    >
      <span className="flex h-6 flex-none items-center border-r border-field-line pr-3 pl-4 text-[0.90625rem] font-medium text-ink-2">
        +91
      </span>
      <input
        id={id}
        type="tel"
        inputMode="numeric"
        autoComplete="tel-national"
        placeholder="98100 12345"
        value={value}
        onChange={(event) => onChange(mobileDigits(event.target.value))}
        aria-invalid={invalid}
        aria-describedby={invalid ? `${id}-error` : `${id}-hint`}
        className="h-full min-w-0 flex-1 bg-transparent px-3 text-[0.90625rem] tracking-wide text-ink outline-none placeholder:text-muted"
      />
    </div>
  )
}

/** One tappable row: icon, title, a short line under it, and a chevron. */
function ActionRow({ icon: Icon, title, hint, onClick, tone = 'accent' }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'group flex w-full cursor-pointer items-center gap-3.5 px-4 py-3.5 text-left transition-colors hover:bg-page',
        focusRing,
        'focus-visible:outline-offset-[-2px]',
      )}
    >
      <span
        className={cn(
          'flex size-9 flex-none items-center justify-center rounded-xl',
          tone === 'rose' ? 'bg-rose text-rose-ink' : 'bg-accent-tint text-accent-ink',
        )}
      >
        <Icon size={17} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className={cn('text-sm font-semibold', tone === 'rose' && 'text-rose-ink')}>{title}</span>
        <span className="truncate text-xs text-muted">{hint}</span>
      </span>
      <ChevronRightIcon size={16} className="flex-none text-muted transition-transform group-hover:translate-x-0.5" />
    </button>
  )
}

/** "Hey Orbi" for this browser: Developers only for now, and hidden when Orbi isn't on for them. */
function OrbiSection() {
  const status = useOrbiStatus()
  const { user } = useAuth()
  if (!status.data?.available || !canUseHeyOrbi(user)) return null
  return (
    <section className="flex flex-col gap-3">
      <Eyebrow>Orbi</Eyebrow>
      <OrbiWakeSetting />
    </section>
  )
}

/** A tiny screen drawn in theme `id` (its colours apply inside the data-theme wrapper). */
function ThemePreview({ id, className, style }) {
  return (
    <span
      data-theme={id}
      aria-hidden="true"
      style={style}
      className={cn('flex h-16 w-full overflow-hidden rounded-xl border border-line bg-page', className)}
    >
      <span className="flex w-4.5 flex-none flex-col items-center gap-1 border-r border-line bg-surface pt-2">
        <span className="size-2 rounded-sm bg-accent" />
        <span className="h-1 w-2.5 rounded-full bg-line" />
        <span className="h-1 w-2.5 rounded-full bg-line" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-1.5 p-1.5">
        <span className="flex flex-col gap-1 rounded-md border border-line bg-surface p-1.5 shadow-card">
          <span className="h-1.5 w-3/4 rounded-full bg-ink" /> {/* theme-ok: text line */}
          <span className="h-1 w-1/2 rounded-full bg-muted" />
        </span>
        <span className="flex gap-1">
          <span className="h-2 w-6 rounded-full bg-accent" />
          <span className="h-2 w-4 rounded-full bg-mint-ink" />
          <span className="h-2 w-3 rounded-full bg-rose-solid" />
        </span>
      </span>
    </span>
  )
}

/** Theme cards: clicking one spreads the theme out from where you clicked. */
function AppearancePicker() {
  const { theme, setTheme } = useTheme()
  const options = [SYSTEM_THEME, ...THEMES]

  function pick(event, id) {
    const box = event.currentTarget.getBoundingClientRect()
    // A keyboard press has no pointer position: start from the card's centre.
    const fromPointer = event.clientX || event.clientY
    setTheme(id, {
      x: fromPointer ? event.clientX : box.left + box.width / 2,
      y: fromPointer ? event.clientY : box.top + box.height / 2,
    })
  }

  return (
    <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4" role="group" aria-label="Colour theme">
      {options.map((option) => {
        const selected = theme === option.id
        return (
          <button
            key={option.id}
            type="button"
            aria-pressed={selected}
            onClick={(event) => pick(event, option.id)}
            className={cn(
              'flex cursor-pointer flex-col gap-2 rounded-2xl border p-1.5 text-left transition-colors',
              selected ? 'border-accent bg-accent-tint' : 'border-line hover:border-field-line hover:bg-page',
              focusRing,
            )}
          >
            {option.id === 'system' ? (
              <span className="relative block">
                <ThemePreview id="light" />
                <ThemePreview
                  id="dark"
                  className="absolute inset-0"
                  style={{ clipPath: 'polygon(100% 0, 100% 100%, 0 100%)' }}
                />
              </span>
            ) : (
              <ThemePreview id={option.id} />
            )}
            <span className="flex items-start justify-between gap-1.5 px-1 pb-0.5">
              <span className="flex min-w-0 flex-col">
                <span className="truncate text-[0.8125rem] font-semibold">{option.name}</span>
                <span className="truncate text-[0.6875rem] text-muted">{option.description}</span>
              </span>
              {selected && (
                <span className="mt-0.5 flex size-4.5 flex-none items-center justify-center rounded-full bg-accent text-white">
                  <CheckIcon size={11} />
                </span>
              )}
            </span>
          </button>
        )
      })}
    </div>
  )
}

/** Name and phone, which people may change themselves; the rest is shown but set by an admin. */
function ProfileForm({ user, onBusyChange, onDirtyChange }) {
  const formId = useId()
  const toast = useToast()
  const { updateProfile } = useAuth()
  const [name, setName] = useState(user.name ?? '')
  const savedDigits = mobileDigits(user.phone ?? '')
  const [phone, setPhone] = useState(savedDigits)
  const [errors, setErrors] = useState({})
  const [saving, setSaving] = useState(false)

  const changes = {}
  if (name.trim() !== (user.name ?? '')) changes.name = name.trim()
  if (phone !== savedDigits) changes.phone = phone
  const dirty = Object.keys(changes).length > 0
  // Tell the dialog, so a stray click outside doesn't throw away unsaved typing.
  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange])

  function edit(setter, field) {
    return (eventOrValue) => {
      setter(eventOrValue?.target ? eventOrValue.target.value : eventOrValue)
      setErrors((current) => ({ ...current, [field]: undefined, form: undefined }))
    }
  }

  function reset() {
    setName(user.name ?? '')
    setPhone(savedDigits)
    setErrors({})
  }

  async function save(event) {
    event.preventDefault()
    const found = {}
    if (name.trim().length < 2) found.name = 'Enter your full name.'
    if ('phone' in changes) {
      const problem = mobileProblem(phone)
      if (problem) found.phone = problem
    }
    if (Object.keys(found).length > 0) return setErrors(found)

    setSaving(true)
    onBusyChange(true)
    try {
      await updateProfile('phone' in changes ? { ...changes, phone: formatMobile(phone) } : changes)
      toast.success('Profile updated')
    } catch (error) {
      setErrors({ form: error.message })
    } finally {
      setSaving(false)
      onBusyChange(false)
    }
  }

  return (
    <form onSubmit={save} className="flex flex-col gap-4" noValidate>
      {errors.form && <Alert>{errors.form}</Alert>}
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField id={`${formId}-name`} label="Full name" error={errors.name}>
          <Input
            id={`${formId}-name`}
            value={name}
            onChange={edit(setName, 'name')}
            autoComplete="name"
            maxLength={100}
            aria-invalid={Boolean(errors.name)}
          />
        </FormField>
        <FormField
          id={`${formId}-phone`}
          label="Mobile number"
          error={errors.phone}
          hint="10 digits, starting with 6, 7, 8 or 9"
        >
          <MobileInput
            id={`${formId}-phone`}
            value={phone}
            onChange={edit(setPhone, 'phone')}
            invalid={Boolean(errors.phone)}
          />
        </FormField>
      </div>

      <div className="flex items-center gap-3 rounded-xl border border-line bg-page/60 px-4 py-3">
        <MailIcon size={17} className="flex-none text-muted" />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-xs font-semibold text-muted">Sign-in email</span>
          <span className="truncate text-sm font-medium">{user.email}</span>
        </div>
        <span className="flex flex-none items-center gap-1.5 text-xs text-muted">
          <LockIcon size={13} />
          Set by an admin
        </span>
      </div>

      {dirty && (
        <div className="flex justify-end gap-2.5">
          <Button type="button" variant="ghost" size="sm" onClick={reset} disabled={saving}>
            Discard
          </Button>
          <Button type="submit" size="sm" loading={saving}>
            Save changes
          </Button>
        </div>
      )}
    </form>
  )
}

/**
 * The signed-in person's account: their photo and details (name and phone editable), shortcuts to their
 * performance and password, and signing out. Opened from their name at the bottom of the sidebar.
 */
export function AccountDialog({ open, onClose, onNavigate }) {
  const { user, can, logout, logoutEverywhere } = useAuth()
  const confirm = useConfirm()
  const navigate = useNavigate()
  const [busy, setBusy] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [photoBusy, setPhotoBusy] = useState(false)
  const photo = useProfilePhoto(user, { onBusyChange: setPhotoBusy })

  function go(path) {
    onClose()
    onNavigate?.()
    navigate(path)
  }

  async function signOutEverywhere() {
    await confirm({
      title: 'Sign out of all devices?',
      body: 'You’ll be signed out here and on every other phone or computer using your account, and will need your password to sign in again.',
      confirmLabel: 'Sign out everywhere',
      tone: 'danger',
      action: () => logoutEverywhere(),
    })
  }

  const placeLine = [user.team?.name, user.region?.name].filter(Boolean).join(' · ')
  const passwordHint = user.passwordChangedAt
    ? `Last changed ${formatRelativeTime(user.passwordChangedAt)}`
    : 'Keep your account secure'

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Account"
      description="Your profile and sign-in"
      size="lg"
      busy={busy || photoBusy}
      dismissOnBackdrop={!dirty && !photo.pending}
      footer={
        <>
          <Button
            variant="ghost"
            onClick={() => {
              onClose()
              logout()
            }}
            disabled={busy}
            className="mr-auto text-rose-ink hover:bg-rose hover:text-rose-ink"
          >
            <LogoutIcon size={17} />
            Sign out
          </Button>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Close
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-6">
        <section className="flex items-center gap-4">
          {photo.input}
          <ProfilePhotoAvatar user={user} pending={photo.pending} onPick={photo.pick} />
          <div className="flex min-w-0 flex-col gap-1.5">
            <p className="truncate text-lg font-bold tracking-[-0.01em]">{user.name}</p>
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
              {user.role?.name && (
                <Pill tone="lavender" size="sm">
                  {user.role.name}
                </Pill>
              )}
              {placeLine && <span className="text-[0.8125rem] text-muted">{placeLine}</span>}
            </div>
            <div className="pt-1">{photo.actions}</div>
          </div>
        </section>

        <section className="flex flex-col gap-3">
          <Eyebrow>Profile</Eyebrow>
          <ProfileForm user={user} onBusyChange={setBusy} onDirtyChange={setDirty} />
        </section>

        <section className="flex flex-col gap-3">
          <Eyebrow>Appearance</Eyebrow>
          <AppearancePicker />
        </section>

        <OrbiSection />

        <section className="flex flex-col gap-3">
          <Eyebrow>Shortcuts and security</Eyebrow>
          <div className="flex flex-col divide-y divide-line-soft overflow-hidden rounded-2xl border border-line">
            {can(P.LEAD_VIEW) && (
              <ActionRow
                icon={ChartIcon}
                title="My performance"
                hint="Your calls, leads and follow-ups"
                onClick={() => go(`/people/${user.id}`)}
              />
            )}
            <ActionRow icon={KeyIcon} title="Change password" hint={passwordHint} onClick={() => go('/change-password')} />
            <ActionRow
              icon={ShieldIcon}
              title="Sign out of all devices"
              hint="If you used the CRM on a phone or computer that isn’t yours"
              onClick={signOutEverywhere}
              tone="rose"
            />
          </div>
        </section>
      </div>
    </Dialog>
  )
}
