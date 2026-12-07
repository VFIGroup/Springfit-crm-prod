import { useLocation } from 'react-router'
import { PageHeader } from '../components/PageHeader'
import { TextLink } from '../components/ui/TextLink'

/** Placeholder for menu pages that aren't built yet (shown inside the app layout). */
export function ComingSoonPage({ title }) {
  const { pathname } = useLocation()

  return (
    <>
      <PageHeader title={title} />
      <div className="flex w-full max-w-110 flex-col gap-3 rounded-section border border-line bg-surface p-8 shadow-card">
        <h2 className="text-2xl font-bold tracking-tight">Not built yet</h2>
        <p className="text-[0.90625rem] leading-[1.55] text-muted">
          The screen at <span className="font-semibold text-ink-2">{pathname}</span> is coming in a later step.
        </p>
        <TextLink to="/dashboard">Back to dashboard</TextLink>
      </div>
    </>
  )
}
