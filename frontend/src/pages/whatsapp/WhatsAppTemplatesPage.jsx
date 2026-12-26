import { useEffect, useMemo, useState } from 'react'
import { useRefreshTemplates, useTemplateLibrary } from '../../api/whatsapp'
import { useAuth } from '../../auth/useAuth'
import { AlertIcon, NoteIcon, PlusIcon, RefreshIcon, SearchIcon } from '../../components/icons'
import { PageHeader } from '../../components/PageHeader'
import { BUTTON_LABELS, CATEGORY_LABELS, CATEGORY_TONES, MEDIA_LABELS } from '../../components/whatsapp/template-labels'
import { TemplatePreview } from '../../components/whatsapp/TemplatePreview'
import { SearchField } from '../../components/SearchField'
import { useToast } from '../../components/toast/useToast'
import { Alert } from '../../components/ui/Alert'
import { Button } from '../../components/ui/Button'
import { Card } from '../../components/ui/Card'
import { Checkbox } from '../../components/ui/Checkbox'
import { Dialog } from '../../components/ui/Dialog'
import { EmptyState } from '../../components/ui/EmptyState'
import { Pill } from '../../components/ui/Pill'
import { Select } from '../../components/ui/Select'
import { ButtonLink } from '../../components/ui/ButtonLink'
import { Skeleton } from '../../components/ui/Skeleton'
import { P } from '../../constants/permissions'
import { useUrlParams } from '../../hooks/useUrlParams'
import { cn } from '../../lib/cn'
import { formatDateTime, formatRelativeTime } from '../../lib/format'
import { focusRing } from '../../lib/styles'
import { TemplateActions, TemplateDrafts } from './TemplateActions'
import { TemplateAnalytics } from './TemplateAnalytics'

// WhatsApp → Templates: each brand's message templates, read from Meta every 15 minutes; for
// people with whatsapp.templates also drafts, the editor's actions and analytics.

const STATUS_GROUPS = [
  { key: 'approved', label: 'Approved', tone: 'mint' },
  { key: 'pending', label: 'Pending', tone: 'sun' },
  { key: 'rejected', label: 'Rejected', tone: 'rose' },
  { key: 'paused', label: 'Paused', tone: 'peach' },
  { key: 'disabled', label: 'Disabled', tone: 'neutral' },
  { key: 'other', label: 'Other', tone: 'neutral' },
]
const STATUS_INFO = Object.fromEntries(STATUS_GROUPS.map((group) => [group.key, group]))
// "Sendable from chats" for a template the chat sender can handle, by its status.
const SENDABLE_BY_STATUS = {
  approved: 'Yes',
  pending: 'Yes, once approved',
  rejected: 'No: Meta rejected it',
  paused: 'Not while paused',
  disabled: 'No: disabled by Meta',
}
const QUALITY = {
  GREEN: { label: 'High quality', dot: 'bg-mint-ink', tone: 'mint' },
  YELLOW: { label: 'Medium quality', dot: 'bg-sun-ink', tone: 'sun' },
  RED: { label: 'Low quality', dot: 'bg-rose-ink', tone: 'rose' },
  UNKNOWN: { label: 'Quality not rated yet', dot: 'bg-neutral-ink/50', tone: 'neutral' },
}
const REJECTED_REASONS = {
  ABUSIVE_CONTENT: 'Abusive content',
  INVALID_FORMAT: 'Invalid format',
  PROMOTIONAL: 'Promotional content in a utility template',
  TAG_CONTENT_MISMATCH: 'Content does not match the category',
  SCAM: 'Flagged as a scam',
}
const shortId = (id) => (id ? `${id.slice(0, 4)}…${id.slice(-4)}` : '—')

function Detail({ label, children }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-[0.75rem] font-semibold tracking-wide text-muted uppercase">{label}</dt>
      <dd className="text-[0.875rem] break-words">{children ?? '—'}</dd>
    </div>
  )
}

function TemplateDetails({ template, canManage, onDeleted }) {
  const [showSamples, setShowSamples] = useState(true)
  const status = STATUS_INFO[template.statusGroup] ?? STATUS_INFO.other
  const quality = QUALITY[template.quality] ?? QUALITY.UNKNOWN
  const partLabel = (part) => (part.startsWith('button-') ? `Button ${Number(part.slice(7)) + 1} link` : part === 'header' ? 'Header' : 'Body')
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="mr-auto text-lg font-bold break-all">{template.name}</h2>
        <Pill tone={status.tone}>{status.label}</Pill>
        {template.category && <Pill tone={CATEGORY_TONES[template.category] ?? 'neutral'}>{CATEGORY_LABELS[template.category] ?? template.category}</Pill>}
      </div>
      {canManage && <TemplateActions template={template} onDeleted={onDeleted} />}
      {template.statusGroup === 'rejected' && (
        <Alert tone="error">
          Meta rejected this template{template.rejectedReason ? `: ${REJECTED_REASONS[template.rejectedReason] ?? template.rejectedReason}` : '.'}
        </Alert>
      )}
      {template.statusGroup === 'paused' && (
        <Alert tone="warning">Meta paused this template because of customer feedback. It can’t be sent until it’s active again.</Alert>
      )}
      <div className="flex items-center justify-between gap-3">
        <span className="text-[0.8125rem] text-muted">Preview</span>
        {template.variables.some((variable) => variable.example) && (
          <label className="flex cursor-pointer items-center gap-2 text-[0.8125rem]">
            <Checkbox checked={showSamples} onChange={(event) => setShowSamples(event.target.checked)} />
            Show sample values
          </label>
        )}
      </div>
      <TemplatePreview
        header={template.header}
        body={template.body}
        footer={template.footer}
        buttons={template.buttons}
        variables={template.variables}
        showSamples={showSamples}
      />
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
        <Detail label="Language">{template.language}</Detail>
        <Detail label="Quality">
          <span className="inline-flex items-center gap-1.5">
            <span className={cn('size-2 rounded-full', quality.dot)} aria-hidden="true" />
            {quality.label}
          </span>
        </Detail>
        <Detail label="Sendable from chats">
          {!template.crmSendable
            ? `No: ${template.sendProblems?.[0] ?? 'the CRM can’t send this kind of template'}`
            : (SENDABLE_BY_STATUS[template.statusGroup] ?? 'No')}
        </Detail>
        <Detail label="Meta template ID">
          <span className="font-mono text-[0.8125rem]">{template.metaId}</span>
        </Detail>
        <Detail label="First seen">{formatDateTime(template.firstSeenAt)}</Detail>
        <Detail label="Last read from Meta">{formatDateTime(template.syncedAt)}</Detail>
      </dl>
      <div className="flex flex-col gap-2">
        <h3 className="text-[0.875rem] font-semibold">Variables</h3>
        {template.variables.length === 0 ? (
          <p className="text-[0.84375rem] text-muted">No variables: the text is sent as it is.</p>
        ) : (
          <div className="overflow-x-auto rounded-control border border-line">
            <table className="w-full text-left text-[0.84375rem]">
              <caption className="sr-only">Variables of {template.name}</caption>
              <thead className="bg-page text-[0.75rem] text-muted">
                <tr>
                  <th scope="col" className="px-3 py-2 font-semibold">Where</th>
                  <th scope="col" className="px-3 py-2 font-semibold">Variable</th>
                  <th scope="col" className="px-3 py-2 font-semibold">Sample given to Meta</th>
                </tr>
              </thead>
              <tbody>
                {template.variables.map((variable) => (
                  <tr key={`${variable.part}-${variable.key}`} className="border-t border-line">
                    <td className="px-3 py-2">{partLabel(variable.part)}</td>
                    <td className="px-3 py-2 font-mono">{`{{${variable.key}}}`}</td>
                    <td className="px-3 py-2 break-all">{variable.example || <span className="text-muted">—</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {template.buttons.length > 0 && (
        <div className="flex flex-col gap-2">
          <h3 className="text-[0.875rem] font-semibold">Buttons</h3>
          <ul className="flex flex-col gap-1.5 text-[0.84375rem]">
            {template.buttons.map((button, index) => (
              <li key={index} className="flex flex-wrap items-center gap-2">
                <Pill size="sm" tone="neutral">{BUTTON_LABELS[button.type] ?? button.type}</Pill>
                <span className="font-medium">{button.text}</span>
                {(button.url || button.phone) && <span className="break-all text-muted">{button.url ?? button.phone}</span>}
                {button.dynamic && <Pill size="sm" tone="sky">Link ends with a variable</Pill>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}

function BrandTabs({ brands, value, onChange }) {
  return (
    <div role="tablist" aria-label="Brand" className="flex w-fit max-w-full gap-1 overflow-x-auto rounded-control border border-line bg-surface p-1 shadow-xs scrollbar-thin">
      {brands.map((brand) => (
        <button
          key={brand.brand}
          type="button"
          role="tab"
          aria-selected={value === brand.brand}
          onClick={() => onChange(brand.brand)}
          className={cn(
            'flex shrink-0 cursor-pointer items-center gap-2 rounded-[0.5rem] px-3 py-1.5 text-[0.875rem] font-semibold whitespace-nowrap transition-colors',
            value === brand.brand ? 'bg-ink text-surface' : 'text-ink-2 hover:bg-page',
            focusRing,
          )}
        >
          {brand.label}
          <span className={cn('rounded-full px-1.5 text-[0.71875rem]', value === brand.brand ? 'bg-surface/20' : 'bg-page text-muted')}>
            {brand.total}
          </span>
          {brand.connected && brand.lastError && <AlertIcon className="size-3.5 text-rose-ink" aria-label="Last read failed" />}
        </button>
      ))}
    </div>
  )
}

function SyncBar({ brand, refreshing, onRefresh, syncEveryMinutes }) {
  if (!brand) return null
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.84375rem] text-muted">
        <span>
          {brand.lastSyncedAt ? (
            <>
              Last synced <time dateTime={brand.lastSyncedAt} title={formatDateTime(brand.lastSyncedAt)} className="font-semibold text-ink-2">{formatRelativeTime(brand.lastSyncedAt)}</time>
            </>
          ) : (
            'Not read from Meta yet'
          )}
        </span>
        {brand.accountId && <span title={brand.accountId}>Account {shortId(brand.accountId)}</span>}
        <span>Checked every {syncEveryMinutes} minutes</span>
        <Button size="sm" variant="secondary" className="ml-auto" loading={refreshing} onClick={onRefresh} disabled={!brand.connected}>
          {!refreshing && <RefreshIcon className="size-4" aria-hidden="true" />}
          Refresh now
        </Button>
      </div>
      {!brand.connected && (
        <Alert tone="info">{brand.label} has no WhatsApp number with sending on, so there are no templates to read.</Alert>
      )}
      {brand.connected && brand.lastError && (
        <Alert tone="error">
          The last read failed {formatRelativeTime(brand.lastError.at)}: {brand.lastError.message}
          {brand.lastSyncedAt ? ' The list below is from the last good read.' : ''}
        </Alert>
      )}
    </div>
  )
}

function TemplateRow({ template, selected, onSelect }) {
  const status = STATUS_INFO[template.statusGroup] ?? STATUS_INFO.other
  const quality = QUALITY[template.quality] ?? QUALITY.UNKNOWN
  return (
    <li>
      <button
        type="button"
        onClick={() => onSelect(template.id)}
        aria-current={selected || undefined}
        className={cn(
          'flex w-full cursor-pointer flex-col gap-1.5 rounded-control border px-3 py-2.5 text-left transition-colors',
          selected ? 'border-ink/40 bg-page' : 'border-line bg-surface hover:bg-page',
          focusRing,
        )}
      >
        <span className="flex items-center gap-2">
          <span className={cn('size-2 shrink-0 rounded-full', quality.dot)} title={quality.label} aria-label={quality.label} />
          <span className="min-w-0 truncate font-semibold">{template.name}</span>
          <span className="ml-auto shrink-0 text-[0.75rem] text-muted">{template.language}</span>
        </span>
        <span className="line-clamp-2 text-[0.8125rem] text-muted">{template.body}</span>
        <span className="flex flex-wrap items-center gap-1.5">
          <Pill size="sm" tone={status.tone}>{status.label}</Pill>
          {template.category && <Pill size="sm" tone={CATEGORY_TONES[template.category] ?? 'neutral'}>{CATEGORY_LABELS[template.category] ?? template.category}</Pill>}
          {template.header && template.header.format !== 'TEXT' && <Pill size="sm" tone="plain">{MEDIA_LABELS[template.header.format] ?? template.header.format}</Pill>}
          {template.buttons.length > 0 && <Pill size="sm" tone="plain">{template.buttons.length} button{template.buttons.length > 1 ? 's' : ''}</Pill>}
          {template.crmSendable && template.statusGroup === 'approved' && <Pill size="sm" tone="mint">Usable in chats</Pill>}
        </span>
      </button>
    </li>
  )
}

/** Big screens: the preview sits beside the list. Small ones: it opens over it. */
function useWide() {
  const query = '(min-width: 64rem)'
  const [wide, setWide] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches)
  useEffect(() => {
    const media = window.matchMedia(query)
    const update = () => setWide(media.matches)
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  return wide
}

const VIEWS = [
  { key: 'library', label: 'Library' },
  { key: 'drafts', label: 'Drafts' },
  { key: 'analytics', label: 'Analytics' },
]

function ViewSwitch({ value, onChange }) {
  return (
    <div role="tablist" aria-label="Templates views" className="flex w-fit max-w-full gap-1 overflow-x-auto rounded-control border border-line bg-surface p-1 shadow-xs">
      {VIEWS.map((view) => (
        <button
          key={view.key}
          type="button"
          role="tab"
          aria-selected={value === view.key}
          onClick={() => onChange(view.key)}
          className={cn(
            'flex h-9 flex-none cursor-pointer items-center rounded-[10px] px-4 text-[0.84375rem] font-semibold whitespace-nowrap transition-colors',
            focusRing,
            value === view.key ? 'bg-accent text-white' : 'text-ink-3 hover:text-ink',
          )}
        >
          {view.label}
        </button>
      ))}
    </div>
  )
}

export function WhatsAppTemplatesPage() {
  const toast = useToast()
  const { can } = useAuth()
  const canManage = can(P.WHATSAPP_TEMPLATES)
  const wide = useWide()
  const [params, setParams] = useUrlParams()
  const [search, setSearch] = useState(params.get('q') ?? '')
  const brand = params.get('brand') ?? ''
  const view = canManage && VIEWS.some((item) => item.key === params.get('view')) ? params.get('view') : 'library'
  const filters = {
    brand: brand || undefined,
    status: params.get('status') || undefined,
    category: params.get('category') || undefined,
    quality: params.get('quality') || undefined,
    sendable: params.get('sendable') || undefined,
    q: params.get('q') || undefined,
  }
  const library = useTemplateLibrary(filters)
  const refresh = useRefreshTemplates()
  const [selectedId, setSelectedId] = useState(null)

  const brands = useMemo(() => library.data?.brands ?? [], [library.data])
  const activeBrand = brands.find((item) => item.brand === (brand || library.data?.brand)) ?? null
  const templates = useMemo(() => library.data?.templates ?? [], [library.data])
  const selected = templates.find((item) => item.id === selectedId) ?? (wide ? templates[0] : null) ?? null
  const filtering = Boolean(filters.status || filters.category || filters.quality || filters.sendable || filters.q)

  // Open on the first brand with a number.
  useEffect(() => {
    if (!brand && brands.length) {
      const first = brands.find((item) => item.connected) ?? brands[0]
      setParams({ brand: first.brand })
    }
  }, [brand, brands, setParams])

  // Search as you type, a moment after the last key.
  useEffect(() => {
    const timer = setTimeout(() => {
      if ((params.get('q') ?? '') !== search.trim()) setParams({ q: search.trim() })
    }, 300)
    return () => clearTimeout(timer)
  }, [search, params, setParams])

  const onRefresh = async () => {
    try {
      const result = await refresh.mutateAsync(activeBrand.brand)
      if (result.skipped) toast.success('Already up to date', 'Templates were read from Meta a few seconds ago.')
      else if (result.ok) toast.success(`${activeBrand.label}: ${result.count} template${result.count === 1 ? '' : 's'} read from Meta`)
      else toast.error('Couldn’t read the templates', result.message)
    } catch (error) {
      toast.error('Couldn’t read the templates', error.message)
    }
  }

  const counts = activeBrand?.counts ?? {}
  const list = (
    <>
      {library.isPending && (
        <ul className="flex flex-col gap-2" aria-label="Loading templates">
          {[0, 1, 2, 3, 4].map((index) => (
            <Skeleton key={index} className="h-20 w-full" />
          ))}
        </ul>
      )}
      {library.isError && (
        <Alert tone="error" className="flex flex-wrap items-center gap-3">
          <span>{library.error.message}</span>
          <Button size="sm" variant="secondary" onClick={() => library.refetch()}>
            Try again
          </Button>
        </Alert>
      )}
      {library.data && templates.length === 0 && (
        <EmptyState
          icon={filtering ? SearchIcon : NoteIcon}
          title={
            filtering
              ? 'No templates match'
              : activeBrand && !activeBrand.connected
                ? 'No templates to show'
                : activeBrand?.lastSyncedAt
                  ? 'No templates in this account yet'
                  : 'Templates not read yet'
          }
          description={
            filtering
              ? 'Try another status, category or search.'
              : activeBrand && !activeBrand.connected
                ? 'Templates are read once this brand has a WhatsApp number with sending on.'
                : activeBrand?.lastSyncedAt
                  ? 'Templates made in WhatsApp Manager show here after the next read.'
                  : 'Use “Refresh now” to read this brand’s templates from Meta.'
          }
          action={
            filtering ? (
              <Button size="sm" variant="secondary" onClick={() => { setSearch(''); setParams({ status: '', category: '', quality: '', sendable: '', q: '' }) }}>
                Clear filters
              </Button>
            ) : null
          }
        />
      )}
      {templates.length > 0 && (
        <ul className={cn('flex flex-col gap-2', library.isFetching && !library.isPending && 'opacity-70')} aria-label={`${activeBrand?.label ?? ''} templates`}>
          {templates.map((template) => (
            <TemplateRow key={template.id} template={template} selected={selected?.id === template.id} onSelect={setSelectedId} />
          ))}
        </ul>
      )}
    </>
  )

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        eyebrow="WhatsApp"
        title="Templates"
        badge={canManage ? null : <Pill tone="neutral" size="sm">Read-only</Pill>}
        actions={
          canManage && (
            <ButtonLink to={`/whatsapp/templates/new${activeBrand ? `?brand=${activeBrand.brand}` : ''}`}>
              <PlusIcon className="size-4" aria-hidden="true" />
              New template
            </ButtonLink>
          )
        }
      />
      <p className="-mt-2 max-w-3xl text-[0.875rem] text-muted">
        Each brand’s WhatsApp message templates, read from its own WhatsApp account. Approved templates can be sent from
        a chat with “Send a template”.
      </p>

      {brands.length > 0 && <BrandTabs brands={brands} value={activeBrand?.brand} onChange={(key) => { setSelectedId(null); setParams({ brand: key }) }} />}
      {canManage && <ViewSwitch value={view} onChange={(key) => setParams({ view: key === 'library' ? '' : key })} />}
      {view === 'drafts' && activeBrand && <TemplateDrafts key={activeBrand.brand} brand={activeBrand.brand} brandLabel={activeBrand.label} />}
      {view === 'analytics' && activeBrand && <TemplateAnalytics brand={activeBrand.brand} brandLabel={activeBrand.label} />}
      {view === 'library' && (
      <>
      <SyncBar brand={activeBrand} refreshing={refresh.isPending} onRefresh={onRefresh} syncEveryMinutes={library.data?.syncEveryMinutes ?? 15} />

      <div className="flex flex-wrap items-end gap-2.5">
        <SearchField
          label="Search templates"
          placeholder="Search name or text"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          className="w-full sm:w-64"
        />
        <Select aria-label="Status" value={filters.status ?? ''} onChange={(event) => setParams({ status: event.target.value })} wrapperClassName="w-full sm:w-auto">
          <option value="">All statuses ({activeBrand?.total ?? 0})</option>
          {STATUS_GROUPS.filter((group) => group.key !== 'other' || counts.other).map((group) => (
            <option key={group.key} value={group.key}>
              {group.label} ({counts[group.key] ?? 0})
            </option>
          ))}
        </Select>
        <Select aria-label="Category" value={filters.category ?? ''} onChange={(event) => setParams({ category: event.target.value })} wrapperClassName="w-full sm:w-auto">
          <option value="">All categories</option>
          {Object.entries(CATEGORY_LABELS).map(([key, label]) => (
            <option key={key} value={key}>{label}</option>
          ))}
        </Select>
        <Select aria-label="Quality" value={filters.quality ?? ''} onChange={(event) => setParams({ quality: event.target.value })} wrapperClassName="w-full sm:w-auto">
          <option value="">Any quality</option>
          {Object.entries(QUALITY).map(([key, info]) => (
            <option key={key} value={key}>{info.label}</option>
          ))}
        </Select>
        <label className="flex h-10 cursor-pointer items-center gap-2 text-[0.84375rem]">
          <Checkbox checked={Boolean(filters.sendable)} onChange={(event) => setParams({ sendable: event.target.checked ? 'true' : '' })} />
          Usable in chats
        </label>
      </div>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]">
        <section aria-label="Template list" className="min-w-0">
          {library.data && templates.length > 0 && (
            <p className="mb-2 text-[0.8125rem] text-muted" aria-live="polite">
              {templates.length} template{templates.length === 1 ? '' : 's'}
            </p>
          )}
          {list}
        </section>
        {wide && (
          <aside aria-label="Template preview" className="min-w-0">
            <Card className="sticky top-0 p-5">
              {selected ? (
                <TemplateDetails key={selected.id} template={selected} canManage={canManage} onDeleted={() => setSelectedId(null)} />
              ) : (
                <p className="text-[0.875rem] text-muted">Pick a template to preview it.</p>
              )}
            </Card>
          </aside>
        )}
      </div>

      {!wide && selected && (
        <Dialog open onClose={() => setSelectedId(null)} title="Template preview">
          <TemplateDetails key={selected.id} template={selected} canManage={canManage} onDeleted={() => setSelectedId(null)} />
        </Dialog>
      )}
      </>
      )}
    </div>
  )
}
