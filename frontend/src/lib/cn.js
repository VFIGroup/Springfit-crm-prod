import { clsx } from 'clsx'
import { extendTailwindMerge } from 'tailwind-merge'

// Teach tailwind-merge the custom radius and shadow names from index.css,
// so cn('rounded-control', 'rounded-full') keeps only 'rounded-full'.
const twMerge = extendTailwindMerge({
  extend: {
    theme: {
      radius: ['control', 'card', 'section', 'panel'],
      shadow: ['card', 'accent'],
    },
  },
})

/**
 * Join class names. When two Tailwind classes conflict, the later one wins:
 *   cn('h-11 text-sm', isLarge && 'h-13 text-[15px]')
 */
export function cn(...inputs) {
  return twMerge(clsx(inputs))
}
