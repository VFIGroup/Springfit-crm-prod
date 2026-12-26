import { useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { useAudienceSegments, useSegmentAction } from '../../../api/audience'
import { useAuth } from '../../../auth/useAuth'
import { SearchField } from '../../../components/SearchField'
import { AlertIcon, CopyPlusIcon, ListIcon, MoreIcon, PencilIcon, PlusIcon, RefreshIcon, TrashIcon } from '../../../components/icons'
import { useToast } from '../../../components/toast/useToast'
import { buttonStyles } from '../../../components/ui/button-styles'
import { Card } from '../../../components/ui/Card'
import { ConfirmDialog } from '../../../components/ui/ConfirmDialog'
import { EmptyState } from '../../../components/ui/EmptyState'
import { Menu } from '../../../components/ui/Menu'
import { Pagination } from '../../../components/ui/Pagination'
import { Pill } from '../../../components/ui/Pill'
import { Select } from '../../../components/ui/Select'
import { Skeleton } from '../../../components/ui/Skeleton'
import { P } from '../../../constants/permissions'
import { useDebouncedValue } from '../../../hooks/useDebouncedValue'
import { cn } from '../../../lib/cn'
import { formatDate, formatRelativeTime } from '../../../lib/format'
import { focusRing } from '../../../lib/styles'
import { TYPE_INFO, cellClass, headClass, labelsFrom, number } from './audienceFormat'

const PAGE_SIZE = 20
const COLUMNS = [
  { key: 'name', label: 'Segment', className: 'min-w-60 pl-5' },
  { key: 'brand', label: 'Brand', className: 'w-28' },
  { key: 'type', label: 'Type', className: 'w-28' },
  { key: 'contacts', label: 'Contacts', className: 'w-28 text-right' },
  { key: 'eligible', label: 'Eligible', className: 'w-28 text-right' },
  { key: 'created', label: 'Created', className: 'w-40' },
  { key: 'updated', label: 'Last updated', className: 'w-32' },
  { key: 'calculated', label: 'Counted', className: 'w-32' },
  { key: 'actions', label: 'Actions', className: 'w-14 pr-5' },
]


function RowMenu({ segment, onAction }) {
  const { can } = useAuth()
  const ref = useRef(null)
  const [open, setOpen] = useState(false)
  const archived = segment.status === 'archived'
  return (
    <>
      <button ref={ref} type="button" aria-label={`Actions for ${segment.name}`} onClick={() => setOpen(true)} className={cn('flex size-9 cursor-pointer items-center justify-center rounded-xl text-muted hover:bg-page hover:text-ink', focusRing)}>
        <MoreIcon size={18} />
      </button>
      <Menu
        anchorRef={ref}
        open={open}
        onClose={() => setOpen(false)}
        items={[
          { key: 'open', label: can(P.AUDIENCE_SEGMENT_EDIT) && !archived ? 'Open and edit' : 'Open', icon: PencilIcon, onSelect: () => onAction('open', segment) },
          { key: 'recount', label: 'Count again', icon: RefreshIcon, onSelect: () => onAction('recalculate', segment), hidden: archived },
          { key: 'duplicate', label: 'Duplicate', icon: CopyPlusIcon, onSelect: () => onAction('duplicate', segment), hidden: !can(P.AUDIENCE_SEGMENT_CREATE) },
          { key: 'archive', label: 'Archive', icon: TrashIcon, tone: 'danger', onSelect: () => onAction('archive', segment), hidden: archived || !can(P.AUDIENCE_SEGMENT_ARCHIVE) },
          { key: 'restore', label: 'Restore', icon: RefreshIcon, onSelect: () => onAction('restore', segment), hidden: !archived || !can(P.AUDIENCE_SEGMENT_ARCHIVE) },
        ]}
      />
    </>
  )
}

export function SegmentsTab({ brand, config, params, update }) {
  const { can } = useAuth()
  const toast = useToast()
  const navigate = useNavigate()
  const [search, setSearch] = useState(params.get('q') ?? '')
  const q = useDebouncedValue(search.trim(), 300)
  const page = Number(params.get('page') ?? 1)
  const status = params.get('status') ?? 'active'
  const type = params.get('type') ?? ''
  const sort = params.get('sort') ?? 'updated'
  const list = useAudienceSegments({ brand: brand || undefined, q: q || undefined, status, type: type || undefined, sort, page, limit: PAGE_SIZE })
  const action = useSegmentAction()
  const [archiving, setArchiving] = useState(null)
  const labels = labelsFrom(config)
  const data = list.data
  const segments = data?.segments ?? []
  const newLink = `/whatsapp/audience/segments/new${brand ? `?brand=${brand}` : ''}`

  async function run(name, segment) {
    if (name === 'open') return navigate(`/whatsapp/audience/segments/${segment.id}`)
    if (name === 'archive') return setArchiving(segment)
    try {
      const result = await action.mutateAsync({ id: segment.id, action: name })
      if (name === 'duplicate') {
        toast.success('Segment duplicated', result.name)
        navigate(`/whatsapp/audience/segments/${result.id}`)
      } else if (name === 'restore') toast.success('Segment restored', segment.name)
      else toast.success('Counted again', `${number(result.counts.contacts)} contacts, ${number(result.counts.eligible)} eligible`)
    } catch (error) {
      toast.error('Couldn’t do that', error.message)
    }
    return undefined
  }

  async function archive() {
    try {
      await action.mutateAsync({ id: archiving.id, action: 'archive' })
      toast.success('Segment archived', 'It is out of the campaign list; you can restore it.')
      setArchiving(null)
    } catch (error) {
      toast.error('Couldn’t archive', error.message)
    }
  }

  return (
    <Card className="min-w-0 gap-4 px-0 pt-4 pb-3">
      <div className="flex flex-wrap items-center gap-2 px-5">
        <SearchField
          label="Search segments"
          placeholder="Segment name"
          value={search}
          onChange={(event) => {
            setSearch(event.target.value)
            update({ q: event.target.value })
          }}
          className="h-11 basis-64 [&_input]:text-[0.875rem]"
        />
        <Select variant="filter" aria-label="Status" value={status} onChange={(event) => update({ status: event.target.value === 'active' ? null : event.target.value })} className="h-11 text-[0.8125rem]" wrapperClassName="w-32">
          <option value="active">Active</option>
          <option value="archived">Archived</option>
        </Select>
        <Select variant="filter" aria-label="Type" value={type} onChange={(event) => update({ type: event.target.value })} className="h-11 text-[0.8125rem]" wrapperClassName="w-36">
          <option value="">Any type</option>
          <option value="dynamic">Dynamic</option>
          <option value="static">Static</option>
        </Select>
        <Select variant="filter" aria-label="Sort" value={sort} onChange={(event) => update({ sort: event.target.value === 'updated' ? null : event.target.value })} className="h-11 text-[0.8125rem]" wrapperClassName="w-48">
          <option value="updated">Recently updated</option>
          <option value="name">Name A–Z</option>
          <option value="contacts">Most contacts</option>
        </Select>
        {can(P.AUDIENCE_SEGMENT_CREATE) && (
          <Link to={newLink} className={buttonStyles({ className: 'ml-auto h-11' })}>
            <PlusIcon size={18} /> New segment
          </Link>
        )}
      </div>

      {list.isError ? (
        <EmptyState icon={AlertIcon} tone="rose" title="Can’t load segments" description={list.error.message} />
      ) : data && segments.length === 0 ? (
        <EmptyState
          icon={ListIcon}
          title={status === 'archived' ? 'No archived segments' : q || type ? 'No segment matches' : 'No segments yet'}
          description="A segment is a group of contacts for a campaign: dynamic ones follow conditions (city, lead status, purchases, consent…), static ones are a list you pick."
          action={
            can(P.AUDIENCE_SEGMENT_CREATE) &&
            status === 'active' && (
              <Link to={newLink} className={buttonStyles()}>
                <PlusIcon size={18} /> New segment
              </Link>
            )
          }
        />
      ) : (
        <div className="overflow-auto px-2 scrollbar-thin">
          <ul aria-label="Segments" className="flex flex-col md:hidden">
            {!data
              ? Array.from({ length: 4 }, (_, index) => <li key={index} className="px-3 py-3"><Skeleton className="h-14 rounded-lg" /></li>)
              : segments.map((segment) => (
                  <li key={segment.id} className="flex items-start gap-2 border-b border-line-soft px-3 py-3 last:border-0">
                    <Link to={`/whatsapp/audience/segments/${segment.id}`} className={cn('flex min-w-0 flex-1 flex-col gap-1', focusRing)}>
                      <span className="flex items-center gap-2">
                        <span className="truncate font-semibold">{segment.name}</span>
                        <Pill size="sm" tone={TYPE_INFO[segment.type].tone}>{TYPE_INFO[segment.type].label}</Pill>
                      </span>
                      <span className="text-[0.8125rem] text-ink-2">
                        {labels.brand(segment.brand)} · {number(segment.counts.contacts)} contacts · {number(segment.counts.eligible)} eligible
                      </span>
                    </Link>
                    <RowMenu segment={segment} onAction={run} />
                  </li>
                ))}
          </ul>
          <table aria-label="Segments" className={cn('hidden w-full min-w-[64rem] border-separate border-spacing-0 text-left text-[0.84375rem] md:table', list.isPlaceholderData && 'opacity-60')}>
            <thead>
              <tr>
                {COLUMNS.map((column) => (
                  <th key={column.key} scope="col" className={cn(headClass, column.className)}>
                    {column.key === 'actions' ? <span className="sr-only">{column.label}</span> : column.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {!data
                ? Array.from({ length: 5 }, (_, index) => (
                    <tr key={index}>
                      {COLUMNS.map((column) => (
                        <td key={column.key} className={cn(cellClass, column.className)}><Skeleton className="h-4 w-3/4 rounded-md" /></td>
                      ))}
                    </tr>
                  ))
                : segments.map((segment) => (
                    <tr key={segment.id} className="group transition-colors hover:bg-page">
                      <td className={cn(cellClass, 'pl-5')}>
                        <Link to={`/whatsapp/audience/segments/${segment.id}`} className={cn('block font-semibold text-ink group-hover:text-accent-ink', focusRing)}>
                          {segment.name}
                        </Link>
                        <span className="line-clamp-1 text-[0.78125rem] text-muted">
                          {segment.description || (segment.type === 'dynamic' ? `${segment.ruleCount} condition${segment.ruleCount === 1 ? '' : 's'}` : 'Picked contacts')}
                        </span>
                      </td>
                      <td className={cn(cellClass, 'text-ink-2')}>{labels.brand(segment.brand)}</td>
                      <td className={cellClass}>
                        <Pill size="sm" tone={TYPE_INFO[segment.type].tone} title={TYPE_INFO[segment.type].hint}>{TYPE_INFO[segment.type].label}</Pill>
                      </td>
                      <td className={cn(cellClass, 'text-right font-semibold tabular-nums')}>{number(segment.counts.contacts)}</td>
                      <td className={cn(cellClass, 'text-right tabular-nums text-mint-ink')}>{number(segment.counts.eligible)}</td>
                      <td className={cn(cellClass, 'text-ink-2')}>
                        <span className="flex flex-col">
                          <span>{formatDate(segment.createdAt)}</span>
                          <span className="text-[0.78125rem] text-muted">{segment.createdBy?.name}</span>
                        </span>
                      </td>
                      <td className={cn(cellClass, 'text-ink-2')}>{formatRelativeTime(segment.updatedAt)}</td>
                      <td className={cn(cellClass, 'text-ink-2')}>{segment.calculatedAt ? formatRelativeTime(segment.calculatedAt) : 'Not yet'}</td>
                      <td className={cn(cellClass, 'pr-5')}><RowMenu segment={segment} onAction={run} /></td>
                    </tr>
                  ))}
            </tbody>
          </table>
          {data?.segments?.[0]?.countsScope === 'yours' && (
            <p className="px-3 pt-3 text-[0.78125rem] text-muted">Counts are of the contacts you can see.</p>
          )}
        </div>
      )}

      {data && data.pagination.total > PAGE_SIZE && (
        <div className="px-5">
          <Pagination page={page} limit={PAGE_SIZE} total={data.pagination.total} totalPages={data.pagination.totalPages} onPageChange={(next) => update({ page: next > 1 ? String(next) : null })} itemLabel="segments" />
        </div>
      )}

      <ConfirmDialog open={Boolean(archiving)} onClose={() => setArchiving(null)} onConfirm={archive} busy={action.isPending} title={`Archive “${archiving?.name}”?`} confirmLabel="Archive" tone="danger">
        It leaves the campaign list and stops being counted. Campaigns already prepared keep their recipient list. You can restore it later.
      </ConfirmDialog>
    </Card>
  )
}
