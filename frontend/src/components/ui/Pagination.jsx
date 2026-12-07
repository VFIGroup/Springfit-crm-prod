import { ChevronLeftIcon, ChevronRightIcon } from '../icons'
import { Button } from './Button'

/** "Showing 21–40 of 57" with previous/next buttons. */
export function Pagination({ page, limit, total, totalPages, onPageChange, itemLabel = 'results' }) {
  if (!total) return null
  const from = (page - 1) * limit + 1
  const to = Math.min(page * limit, total)

  return (
    <nav aria-label="Pagination" className="flex flex-wrap items-center justify-between gap-3">
      <p className="text-[0.8125rem] text-muted">
        Showing <span className="font-semibold text-ink-2">{from}–{to}</span> of{' '}
        <span className="font-semibold text-ink-2">{total}</span> {itemLabel}
      </p>
      {totalPages > 1 && (
        <div className="flex items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => onPageChange(page - 1)}
            disabled={page <= 1}
            aria-label="Previous page"
          >
            <ChevronLeftIcon size={16} />
            Previous
          </Button>
          <span className="px-1 text-[0.8125rem] text-muted tabular-nums">
            {page} / {totalPages}
          </span>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => onPageChange(page + 1)}
            disabled={page >= totalPages}
            aria-label="Next page"
          >
            Next
            <ChevronRightIcon size={16} />
          </Button>
        </div>
      )}
    </nav>
  )
}
