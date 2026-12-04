/**
 * Accessibility props for a form control inside <FormField>:
 *   <Input id="email" {...fieldA11y('email', errors.email)} />
 */
export function fieldA11y(id, error, { hasHint = false } = {}) {
  if (error) return { 'aria-invalid': true, 'aria-describedby': `${id}-error` }
  if (hasHint) return { 'aria-describedby': `${id}-hint` }
  return {}
}

/** Turns an ApiError into { formError, fieldErrors } for a form to display. */
export function formErrorsFrom(error) {
  if (error?.code === 'VALIDATION_ERROR' && error.details?.length) {
    return { formError: '', fieldErrors: error.fieldErrors }
  }
  return { formError: error?.message ?? 'Something went wrong. Please try again.', fieldErrors: {} }
}
