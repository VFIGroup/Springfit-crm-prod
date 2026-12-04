import { buttonStyles } from './button-styles'
import { Spinner } from './Spinner'

/**
 * <Button>Save</Button>
 * <Button variant="secondary" size="lg" className="w-full">Cancel</Button>
 * <Button loading>Saving…</Button>   // disabled, with a spinner
 *
 * Variants: primary | secondary | soft | danger | ghost. Sizes: sm | md | lg.
 */
export function Button({
  variant = 'primary',
  size = 'md',
  loading = false,
  disabled,
  className,
  type = 'button',
  children,
  ...props
}) {
  return (
    <button
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={buttonStyles({ variant, size, className })}
      {...props}
    >
      {loading && <Spinner size={16} />}
      {children}
    </button>
  )
}
