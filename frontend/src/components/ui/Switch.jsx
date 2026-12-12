import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'

/** On/off switch. <Switch checked={on} onChange={setOn} label="Auto-assign" /> */
export function Switch({ checked, onChange, disabled, label, size = 'md', className }) {
  const large = size === 'lg'
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        'relative inline-flex flex-none cursor-pointer items-center rounded-full transition-colors duration-200 disabled:cursor-not-allowed disabled:opacity-60',
        large ? 'h-8 w-14' : 'h-6 w-10.5',
        checked ? 'bg-accent' : 'bg-line',
        focusRing,
        className,
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          'absolute left-0.5 rounded-full bg-white shadow-sm transition-transform duration-200 ease-[cubic-bezier(0.2,0.8,0.2,1)] motion-reduce:transition-none', // theme-ok: on the track
          large ? 'size-7' : 'size-5',
          checked && (large ? 'translate-x-6' : 'translate-x-4.5'),
        )}
      />
    </button>
  )
}
