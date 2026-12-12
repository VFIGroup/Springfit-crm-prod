import { RefreshIcon } from '../../../components/icons'
import { FormField } from '../../../components/ui/FormField'
import { Input } from '../../../components/ui/Input'
import { cn } from '../../../lib/cn'
import { fieldA11y } from '../../../lib/forms'
import { generateTemporaryPassword } from '../../../lib/password'
import { focusRing } from '../../../lib/styles'

/**
 * Temporary password chosen by the admin. Shown in plain text (the admin has to share it) with a
 * button to generate a new random one.
 */
export function TemporaryPasswordField({ id, value, onChange, error }) {
  return (
    <FormField
      id={id}
      label="Temporary password"
      error={error}
      hint="They'll be asked to choose their own password the first time they sign in."
    >
      <div className="relative">
        <Input
          id={id}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          autoComplete="off"
          spellCheck={false}
          className="pr-13 font-mono tracking-wide"
          {...fieldA11y(id, error, { hasHint: true })}
        />
        <button
          type="button"
          onClick={() => onChange(generateTemporaryPassword())}
          aria-label="Generate a new password"
          title="Generate a new password"
          className={cn(
            'absolute top-0.75 right-0.75 flex size-11 cursor-pointer items-center justify-center rounded-[11px] text-muted transition-colors hover:bg-page hover:text-accent-ink',
            focusRing,
          )}
        >
          <RefreshIcon size={19} />
        </button>
      </div>
    </FormField>
  )
}
