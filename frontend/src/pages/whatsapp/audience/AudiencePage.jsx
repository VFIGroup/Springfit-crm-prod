import { useEffect, useRef } from 'react'
import { useAudienceConfig, useRefreshAudience } from '../../../api/audience'
import { useAuth } from '../../../auth/useAuth'
import { RefreshIcon } from '../../../components/icons'
import { PageHeader } from '../../../components/PageHeader'
import { useToast } from '../../../components/toast/useToast'
import { Button } from '../../../components/ui/Button'
import { Select } from '../../../components/ui/Select'
import { useUrlParams } from '../../../hooks/useUrlParams'
import { cn } from '../../../lib/cn'
import { focusRing } from '../../../lib/styles'
import { ConsentTab } from './ConsentTab'
import { ContactsTab } from './ContactsTab'
import { ImportsTab } from './ImportsTab'
import { OverviewTab } from './OverviewTab'
import { SegmentsTab } from './SegmentsTab'
import { SuppressionTab } from './SuppressionTab'
import { TagsTab } from './TagsTab'

const TABS = [
  { key: 'overview', label: 'Overview' },
  { key: 'contacts', label: 'All contacts' },
  { key: 'segments', label: 'Segments' },
  { key: 'tags', label: 'Tags' },
  { key: 'imports', label: 'Imports', permission: 'audience.import' },
  { key: 'consent', label: 'Consent' },
  { key: 'suppression', label: 'Suppression list' },
]

function Tabs({ tabs, value, onChange }) {
  const list = useRef(null)
  // On a phone the open tab can be off to the side (a link to Imports): bring it into view.
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'center' })
  }, [value])
  return (
    // Scrolls sideways on a phone instead of widening the page.
    <div ref={list} role="tablist" aria-label="Audience" className="flex w-fit max-w-full gap-1 overflow-x-auto rounded-control border border-line bg-surface p-1 shadow-xs scrollbar-thin">
      {tabs.map((tab) => (
        <button
          key={tab.key}
          id={`audience-tab-${tab.key}`}
          type="button"
          role="tab"
          aria-selected={value === tab.key}
          aria-controls="audience-panel"
          onClick={() => onChange(tab.key)}
          className={cn(
            'flex h-9 flex-none cursor-pointer items-center rounded-[10px] px-3.5 text-[0.8125rem] font-semibold whitespace-nowrap transition-colors',
            focusRing,
            value === tab.key ? 'bg-accent text-white' : 'text-ink-3 hover:text-ink',
          )}
        >
          {tab.label}
        </button>
      ))}
    </div>
  )
}

/**
 * WhatsApp → Audience & Segments: who campaigns can reach. Tabs and the brand are in the URL
 * (?tab=&brand=), so links and Back keep them.
 */
export function AudiencePage() {
  const { can } = useAuth()
  const toast = useToast()
  const [params, update] = useUrlParams()
  const tabs = TABS.filter((tab) => !tab.permission || can(tab.permission))
  const tab = tabs.some((item) => item.key === params.get('tab')) ? params.get('tab') : 'overview'
  const brand = params.get('brand') ?? ''
  const config = useAudienceConfig(brand || undefined)
  const refresh = useRefreshAudience()

  const goTo = (key, extra = {}) => {
    const reset = Object.fromEntries(['q', 'consent', 'tag', 'origin', 'segment', 'eligibility', 'kind', 'status', 'type', 'sort', 'dir', 'section', 'days', 'to', 'source', 'page'].map((name) => [name, null]))
    update({ ...reset, tab: key === 'overview' ? null : key, ...extra })
  }

  async function refreshNow() {
    try {
      await refresh.mutateAsync()
      toast.success('Audience updated from leads, customers, orders and chats')
    } catch (error) {
      toast.error('Couldn’t refresh', error.message)
    }
  }

  const props = { brand, config: config.data, configLoading: config.isPending, params, update, goTo }

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Audience & Segments"
        eyebrow="WhatsApp · contacts, segments and consent for campaigns"
        actions={
          <>
            <Select
              variant="filter"
              aria-label="Brand"
              value={brand}
              onChange={(event) => update({ brand: event.target.value || null })}
              className="h-11 text-[0.8125rem]"
              wrapperClassName="w-48"
            >
              <option value="">All brands</option>
              {(config.data?.brands ?? []).map((item) => (
                <option key={item.key} value={item.key}>{item.label}</option>
              ))}
            </Select>
            <Button variant="secondary" onClick={refreshNow} loading={refresh.isPending} title="Bring in the latest leads, customers, orders and chats">
              {!refresh.isPending && <RefreshIcon size={17} />} Refresh
            </Button>
          </>
        }
      />
      <Tabs tabs={tabs} value={tab} onChange={(key) => goTo(key)} />
      <div id="audience-panel" role="tabpanel" aria-labelledby={`audience-tab-${tab}`} className="flex min-w-0 flex-col gap-5">
        {tab === 'overview' && <OverviewTab {...props} />}
        {tab === 'contacts' && <ContactsTab {...props} />}
        {tab === 'segments' && <SegmentsTab {...props} />}
        {tab === 'tags' && <TagsTab {...props} />}
        {tab === 'imports' && <ImportsTab {...props} />}
        {tab === 'consent' && <ConsentTab {...props} />}
        {tab === 'suppression' && <SuppressionTab {...props} />}
      </div>
    </div>
  )
}
