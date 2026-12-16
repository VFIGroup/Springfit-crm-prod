import { useState } from 'react'
import { checkPhone, phoneInput } from '../lib/phone'
import { cn } from '../lib/cn'
import { CheckCircleIcon } from './icons'
import { FormField } from './ui/FormField'
import { Input } from './ui/Input'
import { Spinner } from './ui/Spinner'

/**
 * A phone number box that checks the number as it's typed (lib/phone.js): letters can't be
 * typed, a clearly wrong number says so at once, "not finished yet" waits until the box is left
 * (or `showErrors` after a submit), and a valid number gets a green tick.
 *
 * `error` (from the server or a lookup) wins over the local check. `optional` allows it empty.
 * Use `phoneOk(value, { optional })` from lib/phone.js to decide whether the form can be sent.
 */
export function PhoneField({
  id,
  label = 'Phone number',
  value,
  onChange,
  error,
  hint = '10-digit mobile, or a landline with its area code (022 2345 6789)',
  optional = false,
  busy = false,
  showErrors = false,
  tollFree = false,
  placeholder = '98765 43210',
  className,
  ...inputProps
}) {
  const [touched, setTouched] = useState(false)
  const check = checkPhone(value, { tollFree })
  const seen = touched || showErrors
  const local =
    check.state === 'invalid' || (check.state === 'short' && seen)
      ? check.message
      : !optional && check.state === 'empty' && showErrors
        ? 'Enter the phone number'
        : null
  const shown = error || local || null
  return (
    <div className={className}>
      <FormField
        id={id}
        label={
          optional ? (
            <>
              {label} <span className="font-normal text-muted">(optional)</span>
            </>
          ) : (
            label
          )
        }
        error={shown}
        hint={shown ? undefined : hint}
      >
        <div className="relative">
          <Input
            id={id}
            type="tel"
            inputMode="tel"
            autoComplete="off"
            value={value ?? ''}
            onChange={(event) => onChange(phoneInput(event.target.value))}
            onBlur={() => setTouched(true)}
            maxLength={20}
            placeholder={placeholder}
            aria-invalid={Boolean(shown) || undefined}
            className={cn((busy || check.state === 'valid') && 'pr-10')}
            {...inputProps}
          />
          {busy ? (
            <Spinner size={16} className="absolute top-1/2 right-3 -translate-y-1/2 text-accent-ink" />
          ) : (
            check.state === 'valid' &&
            !shown && <CheckCircleIcon size={16} aria-hidden="true" className="absolute top-1/2 right-3 -translate-y-1/2 text-mint-ink" />
          )}
        </div>
      </FormField>
    </div>
  )
}
