import { Link } from 'react-router'
import { buttonStyles } from './button-styles'

/** A link that looks like a <Button>. Same `variant` and `size` options. */
export function ButtonLink({ variant = 'primary', size = 'md', className, ...props }) {
  return <Link className={buttonStyles({ variant, size, className })} {...props} />
}
