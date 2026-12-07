import { Label } from './Input'

/**
 * Label + control + error (or hint) underneath.
 * Give the control `{...fieldA11y(id, error)}` (lib/forms.js) so screen readers link them.
 *
 * @param {ReactNode} labelAside  Something on the right of the label, e.g. "Forgot password?"
 */
export function FormField({ id, label, labelAside, error, hint, children }) {
  return (
    <div className="flex flex-col gap-2">
      {labelAside ? (
        <div className="flex items-center justify-between gap-3">
          <Label htmlFor={id}>{label}</Label>
          {labelAside}
        </div>
      ) : (
        <Label htmlFor={id}>{label}</Label>
      )}
      {children}
      {error ? (
        <p id={`${id}-error`} className="text-[0.78125rem] font-medium text-rose-ink">
          {error}
        </p>
      ) : (
        hint && (
          <p id={`${id}-hint`} className="text-[0.78125rem] text-muted">
            {hint}
          </p>
        )
      )}
    </div>
  )
}
