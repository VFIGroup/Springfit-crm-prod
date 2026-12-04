import { useState } from 'react'
import { BrandFilter, RangeSwitch } from './DashboardFilters'
import { DashboardHeader } from './DashboardHeader'
import { FocusBanner } from './FocusBanner'
import { FollowUpsCard } from './FollowUpsCard'
import { FunnelCard } from './FunnelCard'
import { KpiCards } from './KpiCards'
import { LeadsBySourceCard } from './LeadsBySourceCard'
import { RecentLeadsCard } from './RecentLeadsCard'
import { SourceSplitCard } from './SourceSplitCard'

export function DashboardPage() {
  const [range, setRange] = useState('7d')
  // Selecting a brand only highlights the chip for now; it will filter data once the API is wired.
  const [brand, setBrand] = useState('all')

  return (
    <>
      <DashboardHeader />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <BrandFilter value={brand} onChange={setBrand} />
        <RangeSwitch value={range} onChange={setRange} />
      </div>

      <FocusBanner />
      <KpiCards range={range} />

      <div className="flex flex-wrap gap-4">
        <LeadsBySourceCard />
        <SourceSplitCard />
      </div>

      <div className="flex flex-wrap gap-4">
        <FunnelCard />
        <FollowUpsCard />
      </div>

      <RecentLeadsCard />

      <p className="text-xs text-muted">All names, numbers and phone digits on this screen are sample data.</p>
    </>
  )
}
