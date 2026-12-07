import { useCallback } from 'react'
import { useSearchParams } from 'react-router'

/**
 * List pages keep their filters in the URL (?q=&status=&page=…) so refresh, Back and shared
 * links all keep them. Returns the current params and `update(changes)`:
 *   - empty values remove the param
 *   - changing anything other than `page` (or keys listed in `keepPage`) resets to page 1
 *   - history is replaced, so typing in a filter doesn't fill the Back button
 */
export function useUrlParams({ keepPage = [] } = {}) {
  const [params, setParams] = useSearchParams()
  const keepPageKey = keepPage.join(',')

  const update = useCallback(
    (changes) => {
      setParams(
        (current) => {
          const next = new URLSearchParams(current)
          for (const [key, value] of Object.entries(changes)) {
            if (value) next.set(key, value)
            else next.delete(key)
          }
          const keys = Object.keys(changes)
          const keepsPage = keys.includes('page') || keys.every((key) => keepPageKey.split(',').includes(key))
          if (!keepsPage) next.delete('page')
          return next
        },
        { replace: true },
      )
    },
    [setParams, keepPageKey],
  )

  return [params, update]
}
