import { BrandMark } from './BrandMark'
import { Spinner } from './ui/Spinner'

/** Shown while the app checks whether you're signed in. */
export function FullPageLoader() {
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center gap-6 bg-page">
      <BrandMark size="lg" />
      <div role="status" className="flex items-center gap-2.5 text-sm text-muted">
        <Spinner size={18} className="text-accent-ink" />
        Loading…
      </div>
    </div>
  )
}
