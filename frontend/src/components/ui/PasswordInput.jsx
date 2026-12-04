import { useState } from 'react'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'
import { EyeIcon, EyeOffIcon } from '../icons'
import { Input } from './Input'

/** Password field with a show/hide toggle inside it. */
export function PasswordInput({ className, ...props }) {
  const [visible, setVisible] = useState(false)

  return (
    <div className="relative">
      <Input type={visible ? 'text' : 'password'} className={cn('pr-13', className)} {...props} />
      <button
        type="button"
        onClick={() => setVisible((current) => !current)}
        aria-label={visible ? 'Hide password' : 'Show password'}
        className={cn(
          'absolute top-0.75 right-0.75 flex size-11 cursor-pointer items-center justify-center rounded-[11px] text-muted transition-colors hover:text-ink-2',
          focusRing,
        )}
      >
        {visible ? <EyeOffIcon /> : <EyeIcon />}
      </button>
    </div>
  )
}
