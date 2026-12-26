import { useMemo, useState } from 'react'
import { useAudienceContacts, useAudienceSegments } from '../../../api/audience'
import { useAuth } from '../../../auth/useAuth'
import { SearchField } from '../../../components/SearchField'
import { AlertIcon, ContactIcon, DownloadIcon } from '../../../components/icons'
import { Button } from '../../../components/ui/Button'
import { Card } from '../../../components/ui/Card'
import { Checkbox } from '../../../components/ui/Checkbox'
import { EmptyState } from '../../../components/ui/EmptyState'
import { Pagination } from '../../../components/ui/Pagination'
import { Pill } from '../../../components/ui/Pill'
import { Select } from '../../../components/ui/Select'
import { Skeleton } from '../../../components/ui/Skeleton'
import { Spinner } from '../../../components/ui/Spinner'
import { P } from '../../../constants/permissions'
import { useDebouncedValue } from '../../../hooks/useDebouncedValue'
import { cn } from '../../../lib/cn'
import { formatDate, formatRelativeTime } from '../../../lib/format'
import { focusRing } from '../../../lib/styles'
import { ConsentDialog, ExportDialog, SegmentMembersDialog, SuppressDialog, TagDialog } from './ContactDialogs'
import { ContactDrawer } from './ContactDrawer'
import { ConsentPill, EligibilityPill, TagPill } from './audienceBits'
import { cellClass, headClass, labelsFrom, number, rupees } from './audienceFormat'

const PAGE_SIZE = 25
const SORTS = [
  { key: 'lastInteraction', label: 'Last interaction' },
  { key: 'added', label: 'Newest first' },
  { key: 'name', label: 'Name A–Z' },
  { key: 'totalSpent', label: 'Most spent' },
  { key: 'orderCount', label: 'Most orders' },
]
const COLUMNS = [
  { key: 'contact', label: 'Contact', className: 'min-w-52' },
  { key: 'brand', label: 'Brand', className: 'w-28' },
  { key: 'place', label: 'City / state', className: 'w-40' },
  { key: 'lead', label: 'Lead', className: 'w-44' },
  { key: 'owner', label: 'Assigned to', className: 'w-36' },
  { key: 'interest', label: 'Interest', className: 'w-36' },
  { key: 'interaction', label: 'Last interaction', className: 'w-32' },
  { key: 'purchase', label: 'Last purchase', className: 'w-32' },
  { key: 'consent', label: 'Consent', className: 'w-36' },
  { key: 'tags', label: 'Tags & segments', className: 'w-48 pr-5' },
]

/** Filters from the URL, in the shape the API takes (also the target of "all matching"). */
function filtersFrom(params, brand, q) {
  const pick = (key) => params.get(key) || undefined
  return {
    brand: brand || undefined,
    q: q || undefined,
    consent: pick('consent'),
    eligibility: pick('eligibility'),
    origin: pick('origin'),
    tag: brand ? pick('tag') : undefined,
    segment: brand ? pick('segment') : undefined,
    suppressed: pick('suppressed'),
  }
}

export function ContactsTab({ brand, config, params, update }) {
  const { can } = useAuth()
  const [search, setSearch] = useState(params.get('q') ?? '')
  const q = useDebouncedValue(search.trim(), 300)
  const page = Number(params.get('page') ?? 1)
  const sort = params.get('sort') ?? 'lastInteraction'
  const filters = useMemo(() => filtersFrom(params, brand, q), [params, brand, q])
  const list = useAudienceContacts({ ...filters, sort, dir: sort === 'name' ? 'asc' : 'desc', page, limit: PAGE_SIZE })
  const segments = useAudienceSegments({ brand, limit: 100, sort: 'name' }, { enabled: Boolean(brand) })
  const [selected, setSelected] = useState(() => new Set())
  const [allMatching, setAllMatching] = useState(false)
  const [dialog, setDialog] = useState(null)
  const [openId, setOpenId] = useState(null)
  const labels = labelsFrom(config)
  const data = list.data
  const contacts = data?.contacts ?? []
  const total = data?.pagination.total ?? 0
  const tags = config?.tags ?? []

  // New filters start a new selection (adjusted while rendering, not in an effect).
  const filterKey = JSON.stringify(filters)
  const [selectionKey, setSelectionKey] = useState(filterKey)
  if (selectionKey !== filterKey) {
    setSelectionKey(filterKey)
    setSelected(new Set())
    setAllMatching(false)
  }

  const pageIds = contacts.map((contact) => contact.id)
  const pageSelected = pageIds.filter((id) => selected.has(id)).length
  const toggleAll = () => {
    const next = new Set(selected)
    if (pageSelected === pageIds.length) pageIds.forEach((id) => next.delete(id))
    else pageIds.forEach((id) => next.add(id))
    setSelected(next)
    setAllMatching(false)
  }
  const toggle = (id) => {
    const next = new Set(selected)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setSelected(next)
    setAllMatching(false)
  }
  const count = allMatching ? total : selected.size
  const ids = [...selected]
  const target = allMatching ? { request: { filter: filters }, count: total } : { request: { contactIds: ids }, contactIds: ids }
  const bulkLimit = config?.limits?.bulkIds ?? 500
  const closeDialog = () => setDialog(null)
  const filtered = Object.values(filters).some((value) => value && value !== brand)

  const options = (key) => config?.[key] ?? []
  const brandTags = tags.filter((tag) => tag.brand === brand && !tag.archived)

  return (
    <Card className="min-w-0 gap-4 px-0 pt-4 pb-3">
      <div className="flex flex-wrap items-center gap-2 px-5">
        <SearchField
          label="Search contacts"
          placeholder="Name or mobile number"
          value={search}
          onChange={(event) => {
            setSearch(event.target.value)
            update({ q: event.target.value })
          }}
          className="h-11 basis-72 [&_input]:text-[0.875rem]"
        />
        <Select variant="filter" aria-label="Campaign eligibility" value={params.get('eligibility') ?? ''} onChange={(event) => update({ eligibility: event.target.value })} className="h-11 text-[0.8125rem]" wrapperClassName="w-44">
          <option value="">Anyone</option>
          <option value="eligible">Eligible for campaigns</option>
          <option value="reachable">Reachable on WhatsApp</option>
          <option value="not_eligible">Not eligible</option>
        </Select>
        <Select variant="filter" aria-label="Consent" value={params.get('consent') ?? ''} onChange={(event) => update({ consent: event.target.value })} className="h-11 text-[0.8125rem]" wrapperClassName="w-36">
          <option value="">Any consent</option>
          {options('consentStatuses').map((item) => (
            <option key={item.key} value={item.key}>{item.label}</option>
          ))}
        </Select>
        <Select variant="filter" aria-label="Known from" value={params.get('origin') ?? ''} onChange={(event) => update({ origin: event.target.value })} className="h-11 text-[0.8125rem]" wrapperClassName="w-40">
          <option value="">Known from: any</option>
          {options('origins').map((item) => (
            <option key={item.key} value={item.key}>{item.label}</option>
          ))}
        </Select>
        {brand && (
          <>
            <Select variant="filter" aria-label="Tag" value={params.get('tag') ?? ''} onChange={(event) => update({ tag: event.target.value })} className="h-11 text-[0.8125rem]" wrapperClassName="w-36">
              <option value="">Any tag</option>
              {brandTags.map((tag) => (
                <option key={tag.id} value={tag.id}>{tag.name}</option>
              ))}
            </Select>
            <Select variant="filter" aria-label="Segment" value={params.get('segment') ?? ''} onChange={(event) => update({ segment: event.target.value })} className="h-11 text-[0.8125rem]" wrapperClassName="w-44">
              <option value="">Any segment</option>
              {(segments.data?.segments ?? []).map((segment) => (
                <option key={segment.id} value={segment.id}>{segment.name}</option>
              ))}
            </Select>
          </>
        )}
        <Select variant="filter" aria-label="Sort" value={sort} onChange={(event) => update({ sort: event.target.value === 'lastInteraction' ? null : event.target.value })} className="h-11 text-[0.8125rem]" wrapperClassName="w-40">
          {SORTS.map((item) => (
            <option key={item.key} value={item.key}>{item.label}</option>
          ))}
        </Select>
        {list.isFetching && list.isPlaceholderData && <Spinner size={18} className="text-accent-ink" />}
        {can(P.AUDIENCE_EXPORT) && total > 0 && (
          <Button variant="secondary" className="ml-auto h-11" onClick={() => setDialog('export')}>
            <DownloadIcon size={17} /> Export
          </Button>
        )}
      </div>

      {count > 0 && (
        <div role="region" aria-label="Selected contacts" className="mx-5 flex flex-wrap items-center gap-2 rounded-control bg-accent-tint px-4 py-2.5 text-[0.84375rem]">
          <span className="font-semibold">{allMatching ? `All ${number(total)} matching` : `${number(count)} selected`}</span>
          {!allMatching && pageSelected === pageIds.length && total > pageIds.length && (
            <button type="button" onClick={() => setAllMatching(true)} className={cn('cursor-pointer font-semibold text-accent-ink underline', focusRing)}>
              Select all {number(total)} matching
            </button>
          )}
          <span className="ml-auto flex flex-wrap gap-1.5">
            {can(P.AUDIENCE_TAG_MANAGE) && (
              <Button size="sm" variant="secondary" disabled={!brand} title={brand ? undefined : 'Pick a brand first: tags belong to one brand'} onClick={() => setDialog('tags')}>
                Tags
              </Button>
            )}
            {can(P.AUDIENCE_SEGMENT_EDIT) && (
              <Button size="sm" variant="secondary" disabled={!brand} title={brand ? undefined : 'Pick a brand first'} onClick={() => setDialog('members')}>
                Add to segment
              </Button>
            )}
            {can(P.AUDIENCE_SUPPRESSION_MANAGE) && (
              <>
                <Button size="sm" variant="secondary" disabled={allMatching || count > bulkLimit} title={allMatching ? 'Pick contacts on the page: opt-outs are recorded for chosen people' : 'They asked us to stop marketing messages'} onClick={() => setDialog('consent')}>
                  Record opt-out
                </Button>
                <Button size="sm" variant="secondary" disabled={allMatching || count > bulkLimit} onClick={() => setDialog('suppress')}>
                  Do not contact
                </Button>
              </>
            )}
            <Button size="sm" variant="ghost" onClick={() => { setSelected(new Set()); setAllMatching(false) }}>
              Clear
            </Button>
          </span>
        </div>
      )}

      {list.isError ? (
        <EmptyState icon={AlertIcon} tone="rose" title="Can’t load contacts" description={list.error.message} />
      ) : data && contacts.length === 0 ? (
        <EmptyState
          icon={ContactIcon}
          title={filtered ? 'Nobody matches' : 'No contacts yet'}
          description={filtered ? 'Try fewer filters, or search by the last digits of the number.' : 'Contacts appear here as leads, customers and WhatsApp chats come in, or from an import.'}
        />
      ) : (
        <div className="overflow-auto px-2 scrollbar-thin">
          <ul aria-label="Contacts" className={cn('flex flex-col md:hidden', list.isPlaceholderData && 'opacity-60')}>
            {!data
              ? Array.from({ length: 6 }, (_, index) => (
                  <li key={index} className="border-b border-line-soft px-3 py-3.5"><Skeleton className="h-12 rounded-lg" /></li>
                ))
              : contacts.map((contact) => (
                  <li key={contact.id} className="flex items-start gap-3 border-b border-line-soft px-3 py-3 last:border-0">
                    <Checkbox className="mt-1" aria-label={`Select ${contact.name}`} checked={allMatching || selected.has(contact.id)} onChange={() => toggle(contact.id)} />
                    <button type="button" onClick={() => setOpenId(contact.id)} className={cn('flex min-w-0 flex-1 cursor-pointer flex-col gap-1 text-left', focusRing)}>
                      <span className="flex items-start justify-between gap-2">
                        <span className="truncate font-semibold">{contact.name}</span>
                        <ConsentPill status={contact.consent.status} />
                      </span>
                      <span className="text-[0.8125rem] text-ink-2 tabular-nums">
                        {contact.phone} · {labels.brand(contact.brand)}
                        {contact.city && ` · ${contact.city}`}
                      </span>
                      <span className="text-[0.78125rem] text-muted">
                        {contact.leadStatus ? labels.status(contact.leadStatus) : 'No lead'}
                        {contact.lastInteractionAt && ` · ${formatRelativeTime(contact.lastInteractionAt)}`}
                      </span>
                    </button>
                  </li>
                ))}
          </ul>
          <table aria-label="Contacts" className={cn('hidden w-full min-w-[86rem] border-separate border-spacing-0 text-left text-[0.84375rem] md:table', list.isPlaceholderData && 'opacity-60')}>
            <thead>
              <tr>
                <th scope="col" className={cn(headClass, 'w-10 pl-5')}>
                  <Checkbox
                    aria-label="Select this page"
                    checked={allMatching || (pageIds.length > 0 && pageSelected === pageIds.length)}
                    indeterminate={!allMatching && pageSelected > 0 && pageSelected < pageIds.length}
                    onChange={toggleAll}
                  />
                </th>
                {COLUMNS.map((column) => (
                  <th key={column.key} scope="col" className={cn(headClass, column.className)}>{column.label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {!data
                ? Array.from({ length: 8 }, (_, index) => (
                    <tr key={index}>
                      <td className={cn(cellClass, 'pl-5')} />
                      {COLUMNS.map((column) => (
                        <td key={column.key} className={cn(cellClass, column.className)}><Skeleton className="h-4 w-3/4 rounded-md" /></td>
                      ))}
                    </tr>
                  ))
                : contacts.map((contact) => (
                    <tr key={contact.id} className={cn('group transition-colors hover:bg-page', (allMatching || selected.has(contact.id)) && 'bg-accent-tint/40')}>
                      <td className={cn(cellClass, 'pl-5')}>
                        <Checkbox aria-label={`Select ${contact.name}`} checked={allMatching || selected.has(contact.id)} onChange={() => toggle(contact.id)} />
                      </td>
                      <td className={cellClass}>
                        <button type="button" onClick={() => setOpenId(contact.id)} className={cn('block cursor-pointer text-left font-semibold text-ink group-hover:text-accent-ink', focusRing)}>
                          {contact.name}
                        </button>
                        <span className="text-[0.78125rem] text-muted tabular-nums">{contact.phone}</span>
                      </td>
                      <td className={cn(cellClass, 'text-ink-2')}>{labels.brand(contact.brand)}</td>
                      <td className={cn(cellClass, 'text-ink-2')}>{[contact.city, contact.state].filter(Boolean).join(', ') || '—'}</td>
                      <td className={cellClass}>
                        {contact.leadStatus ? (
                          <span className="flex flex-col items-start gap-1">
                            <Pill size="sm" tone={labels.statusTone(contact.leadStatus)}>{labels.status(contact.leadStatus)}</Pill>
                            <span className="text-[0.78125rem] text-muted">{labels.source(contact.leadSource)}</span>
                          </span>
                        ) : (
                          <span className="text-muted">{contact.customerId ? 'Customer only' : 'No lead'}</span>
                        )}
                      </td>
                      <td className={cn(cellClass, 'text-ink-2')}>{contact.assignedTo?.name ?? '—'}</td>
                      <td className={cn(cellClass, 'max-w-36 truncate text-ink-2')} title={contact.interest ?? undefined}>{contact.interest || '—'}</td>
                      <td className={cn(cellClass, 'text-ink-2')}>{contact.lastInteractionAt ? formatRelativeTime(contact.lastInteractionAt) : '—'}</td>
                      <td className={cn(cellClass, 'text-ink-2')}>
                        {contact.lastPurchase ? (
                          <span className="flex flex-col">
                            <span>{formatDate(contact.lastPurchase.at)}</span>
                            <span className="text-[0.78125rem] text-muted tabular-nums">{rupees(contact.lastPurchase.total)}</span>
                          </span>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className={cellClass}>
                        <span className="flex flex-col items-start gap-1">
                          <ConsentPill status={contact.consent.status} />
                          {!contact.eligible && contact.excludedBecause !== 'no_consent' && contact.excludedBecause !== 'opted_out' && <EligibilityPill contact={contact} />}
                        </span>
                      </td>
                      <td className={cn(cellClass, 'pr-5')}>
                        <span className="flex flex-wrap gap-1">
                          {contact.tags.slice(0, 3).map((tag) => <TagPill key={tag.id} tag={tag} />)}
                          {contact.segments.slice(0, 2).map((segment) => (
                            <Pill key={segment.id} size="sm" tone="peach">{segment.name}</Pill>
                          ))}
                          {contact.tags.length + contact.segments.length === 0 && <span className="text-muted">—</span>}
                          {contact.tags.length > 3 && <span className="text-[0.75rem] text-muted">+{contact.tags.length - 3}</span>}
                        </span>
                      </td>
                    </tr>
                  ))}
            </tbody>
          </table>
        </div>
      )}

      {data && total > 0 && (
        <div className="px-5">
          <Pagination page={page} limit={PAGE_SIZE} total={total} totalPages={data.pagination.totalPages} onPageChange={(next) => update({ page: next > 1 ? String(next) : null })} itemLabel="contacts" />
        </div>
      )}

      <ContactDrawer contactId={openId} onClose={() => setOpenId(null)} config={config} tags={tags} />
      {dialog === 'tags' && <TagDialog open onClose={closeDialog} brand={brand} target={target} tags={tags} />}
      {dialog === 'members' && <SegmentMembersDialog open onClose={closeDialog} brand={brand} target={target} />}
      {dialog === 'consent' && <ConsentDialog open onClose={closeDialog} contactIds={ids} config={config} />}
      {dialog === 'suppress' && <SuppressDialog open onClose={closeDialog} contactIds={ids} config={config} />}
      {dialog === 'export' && <ExportDialog open onClose={closeDialog} filters={filters} count={total} limit={config?.limits?.exportRows} />}
    </Card>
  )
}
