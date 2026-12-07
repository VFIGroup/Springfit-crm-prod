import { useEffect, useRef } from 'react'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'

/**
 * Native checkbox in the accent colour. `indeterminate` shows the "some selected" dash
 * (e.g. a select-all box when only part of the page is selected).
 *
 *   <Checkbox checked={all} indeterminate={some} onChange={toggleAll} aria-label="Select all" />
 */
export function Checkbox({ indeterminate = false, className, ...props }) {
  const ref = useRef(null)
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = indeterminate
  }, [indeterminate])

  return (
    <input
      ref={ref}
      type="checkbox"
      className={cn('size-4.5 flex-none cursor-pointer rounded accent-accent', focusRing, className)}
      {...props}
    />
  )
}
