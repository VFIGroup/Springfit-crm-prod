import { useState } from 'react'
import { useLiftSuppression, useSuppress, useSuppressionList } from '../../../api/audience'
import { useAuth } from '../../../auth/useAuth'
import { SearchField } from '../../../components/SearchField'
import { AlertIcon, PlusIcon, ShieldIcon } from '../../../components/icons'
import { useToast } from '../../../components/toast/useToast'
import { Alert } from '../../../components/ui/Alert'
import { Button } from '../../../components/ui/Button'
import { Card } from '../../../components/ui/Card'
import { Checkbox } from '../../../components/ui/Checkbox'
import { Dialog } from '../../../components/ui/Dialog'
import { EmptyState } from '../../../components/ui/EmptyState'
import { FormField } from '../../../components/ui/FormField'
import { Pagination } from '../../../components/ui/Pagination'
import { Pill } from '../../../components/ui/Pill'
import { Select } from '../../../components/ui/Select'
import { Skeleton } from '../../../components/ui/Skeleton'
import { Textarea } from '../../../components/ui/Textarea'
import { P } from '../../../constants/permissions'
import { useDebouncedValue } from '../../../hooks/useDebouncedValue'
import { cn } from '../../../lib/cn'
import { formatDate } from '../../../lib/format'
import { ConsentPill } from './audienceBits'
import { cellClass, headClass, labelsFrom, number } from './audienceFormat'
import { ContactDrawer } from './ContactDrawer'

const PAGE_SIZE = 25

/** Paste numbers (one per line, or separated by commas) to block them for a brand or all brands. */
function AddNumbersDialog({ open, onClose, brand, config }) {
  const toast = useToast()
  const suppress = useSuppress()
  const [target, setTarget] = useState(brand || 'all')
  const [text, setText] = useState('')
  const [country, setCountry] = useState('IN')
  const [reason, setReason] = useState('customer_request')
  const [note, setNote] = useState('')
  const [result, setResult] = useState(null)
  const max = config?.limits?.suppressionPaste ?? 1000
  const phones = text.split(/[\n,;]+/).map((item) => item.trim()).filter(Boolean)

  async function save() {
    try {
      const done = await suppress.mutateAsync({ brand: target, phones, defaultCountry: country, reason, note: note.trim() || undefined })
      toast.success('Do-not-contact list updated', `${number(done.suppressed)} added${done.already ? `, ${number(done.already)} already on it` : ''}`)
      if (done.invalid?.length) setResult(done)
      else onClose()
    } catch (error) {
      toast.error('Couldn’t update the list', error.message)
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      busy={suppress.isPending}
      dismissOnBackdrop={false}
      size="lg"
      title="Add numbers to do not contact"
      description="They are left out of every campaign of the brand, even numbers the CRM hasn’t seen yet. Nobody is messaged."
      footer={
        result ? (
          <Button onClick={onClose}>Done</Button>
        ) : (
          <>
            <Button variant="secondary" onClick={onClose} disabled={suppress.isPending}>Cancel</Button>
            <Button variant="danger" onClick={save} loading={suppress.isPending} disabled={phones.length === 0 || phones.length > max}>
              Block {number(phones.length)} number{phones.length === 1 ? '' : 's'}
            </Button>
          </>
        )
      }
    >
      {result ? (
        <div className="flex flex-col gap-3">
          <Alert tone="warning">{result.invalid.length === 1 ? '1 entry isn’t a phone number and was' : `${number(result.invalid.length)} entries aren’t phone numbers and were`} skipped:</Alert>
          <ul className="max-h-60 overflow-auto rounded-xl border border-line-soft text-[0.8125rem] scrollbar-thin">
            {result.invalid.map((item) => (
              <li key={item.row} className="border-b border-line-soft px-3.5 py-2 last:border-0">Line {item.row}: “{item.value}”</li>
            ))}
          </ul>
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField id="dnc-brand" label="For">
              <Select id="dnc-brand" value={target} onChange={(event) => setTarget(event.target.value)}>
                <option value="all">Every brand</option>
                {(config?.brands ?? []).map((item) => (
                  <option key={item.key} value={item.key}>{item.label}</option>
                ))}
              </Select>
            </FormField>
            <FormField id="dnc-country" label="Country code" hint="For numbers written without one">
              <Select id="dnc-country" value={country} onChange={(event) => setCountry(event.target.value)}>
                {(config?.importCountries ?? [{ key: 'IN', label: 'India (+91)' }]).map((item) => (
                  <option key={item.key} value={item.key}>{item.label}</option>
                ))}
              </Select>
            </FormField>
            <div className="sm:col-span-2">
            <FormField id="dnc-reason" label="Reason">
              <Select id="dnc-reason" value={reason} onChange={(event) => setReason(event.target.value)}>
                {(config?.suppressionReasons ?? []).map((item) => (
                  <option key={item.key} value={item.key}>{item.label}</option>
                ))}
              </Select>
            </FormField>
            </div>
          </div>
          <FormField id="dnc-numbers" label="Mobile numbers" hint={`One per line, or separated by commas. Up to ${number(max)} at a time.`}>
            <Textarea id="dnc-numbers" rows={7} value={text} onChange={(event) => setText(event.target.value)} placeholder={'98765 43210\n+91 91234 56780'} className="font-mono text-[0.84375rem]" data-autofocus />
          </FormField>
          {phones.length > max && <Alert>That is {number(phones.length)} entries; add at most {number(max)} at a time.</Alert>}
          <FormField id="dnc-note" label="Note (optional)">
            <Textarea id="dnc-note" rows={2} maxLength={300} value={note} onChange={(event) => setNote(event.target.value)} />
          </FormField>
        </div>
      )}
    </Dialog>
  )
}

function LiftDialog({ open, onClose, ids }) {
  const toast = useToast()
  const lift = useLiftSuppression()
  const [note, setNote] = useState('')
  async function save() {
    try {
      const done = await lift.mutateAsync({ contactIds: ids, note: note.trim() })
      toast.success('Do not contact lifted', `${number(done.lifted)} contacts. Their consent is unchanged.`)
      onClose()
    } catch (error) {
      toast.error('Couldn’t lift it', error.message)
    }
  }
  return (
    <Dialog
      open={open}
      onClose={onClose}
      busy={lift.isPending}
      dismissOnBackdrop={false}
      size="sm"
      title={`Lift do not contact for ${number(ids.length)}?`}
      description="Opted-out people stay opted out: lifting only removes the block. Say why; it goes in their history."
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={lift.isPending}>Cancel</Button>
          <Button onClick={save} loading={lift.isPending} disabled={!note.trim()}>Lift</Button>
        </>
      }
    >
      <FormField id="lift-many-note" label="Why">
        <Textarea id="lift-many-note" rows={3} maxLength={300} value={note} onChange={(event) => setNote(event.target.value)} data-autofocus />
      </FormField>
    </Dialog>
  )
}

export function SuppressionTab({ brand, config, params, update }) {
  const { can } = useAuth()
  const [search, setSearch] = useState(params.get('q') ?? '')
  const q = useDebouncedValue(search.trim(), 300)
  const page = Number(params.get('page') ?? 1)
  const kind = params.get('kind') ?? 'all'
  const list = useSuppressionList({ brand: brand || undefined, q: q || undefined, kind, page, limit: PAGE_SIZE })
  const [selected, setSelected] = useState(() => new Set())
  const [dialog, setDialog] = useState(null)
  const [openId, setOpenId] = useState(null)
  const labels = labelsFrom(config)
  const manage = can(P.AUDIENCE_SUPPRESSION_MANAGE)
  const entries = list.data?.entries ?? []
  const reasonLabel = (key) => config?.suppressionReasons?.find((item) => item.key === key)?.label ?? key
  const liftable = entries.filter((entry) => entry.suppression.active).map((entry) => entry.id)
  const toggle = (id) => {
    const next = new Set(selected)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setSelected(next)
  }

  return (
    <Card className="min-w-0 gap-4 px-0 pt-4 pb-3">
      <div className="flex flex-wrap items-center gap-2 px-5">
        <SearchField
          label="Search the list"
          placeholder="Name or mobile number"
          value={search}
          onChange={(event) => {
            setSearch(event.target.value)
            update({ q: event.target.value })
          }}
          className="h-11 basis-64 [&_input]:text-[0.875rem]"
        />
        <Select variant="filter" aria-label="Show" value={kind} onChange={(event) => { setSelected(new Set()); update({ kind: event.target.value === 'all' ? null : event.target.value }) }} className="h-11 text-[0.8125rem]" wrapperClassName="w-52">
          <option value="all">Do not contact + opted out</option>
          <option value="suppressed">Do not contact only</option>
          <option value="opted_out">Opted out only</option>
        </Select>
        {manage && selected.size > 0 && (
          <Button variant="secondary" className="h-11" onClick={() => setDialog('lift')}>Lift {number(selected.size)}</Button>
        )}
        {manage && (
          <Button variant="danger" className="ml-auto h-11" onClick={() => setDialog('add')}>
            <PlusIcon size={18} /> Add numbers
          </Button>
        )}
      </div>
      <p className="px-5 text-[0.8125rem] text-muted">
        People here are never in a campaign’s recipients. Opted-out people come off only if they tap “Yes” on a new consent request in their WhatsApp chat; the do-not-contact block needs a note to lift.
      </p>

      {list.isError ? (
        <EmptyState icon={AlertIcon} tone="rose" title="Can’t load the list" description={list.error.message} />
      ) : list.data && entries.length === 0 ? (
        <EmptyState icon={ShieldIcon} tone="mint" title={q ? 'Nobody matches' : 'Nobody is blocked'} description="Opt-outs and do-not-contact numbers show here." />
      ) : (
        <div className="overflow-auto px-2 scrollbar-thin">
          <table aria-label="Do-not-contact list" className={cn('w-full min-w-[60rem] border-separate border-spacing-0 text-left text-[0.84375rem]', list.isPlaceholderData && 'opacity-60')}>
            <thead>
              <tr>
                {manage && <th scope="col" className={cn(headClass, 'w-10 pl-5')}><span className="sr-only">Select</span></th>}
                <th scope="col" className={cn(headClass, !manage && 'pl-5')}>Contact</th>
                {!brand && <th scope="col" className={headClass}>Brand</th>}
                <th scope="col" className={headClass}>Consent</th>
                <th scope="col" className={headClass}>Do not contact</th>
                <th scope="col" className={headClass}>Note</th>
                <th scope="col" className={cn(headClass, 'pr-5')}>Since</th>
              </tr>
            </thead>
            <tbody>
              {!list.data
                ? Array.from({ length: 5 }, (_, index) => (
                    <tr key={index}><td colSpan={7} className={cn(cellClass, 'px-5')}><Skeleton className="h-5 rounded-md" /></td></tr>
                  ))
                : entries.map((entry) => (
                    <tr key={entry.id} className="group hover:bg-page">
                      {manage && (
                        <td className={cn(cellClass, 'pl-5')}>
                          {entry.suppression.active && <Checkbox aria-label={`Select ${entry.name}`} checked={selected.has(entry.id)} onChange={() => toggle(entry.id)} />}
                        </td>
                      )}
                      <td className={cn(cellClass, !manage && 'pl-5')}>
                        <button type="button" onClick={() => setOpenId(entry.id)} className="block cursor-pointer text-left font-semibold group-hover:text-accent-ink">{entry.name}</button>
                        <span className="text-[0.78125rem] text-muted tabular-nums">{entry.phone}</span>
                      </td>
                      {!brand && <td className={cn(cellClass, 'text-ink-2')}>{labels.brand(entry.brand)}</td>}
                      <td className={cellClass}>
                        <span className="flex flex-col items-start gap-0.5">
                          <ConsentPill status={entry.consent.status} />
                          {entry.consent.status === 'opted_out' && entry.consentBy && <span className="text-[0.75rem] text-muted">by {entry.consentBy}</span>}
                        </span>
                      </td>
                      <td className={cellClass}>
                        {entry.suppression.active ? (
                          <span className="flex flex-col items-start gap-0.5">
                            <Pill size="sm" tone="rose">{reasonLabel(entry.suppression.reason)}</Pill>
                            {entry.suppression.by && <span className="text-[0.75rem] text-muted">by {entry.suppression.by}</span>}
                          </span>
                        ) : (
                          <span className="text-muted">—</span>
                        )}
                      </td>
                      <td className={cn(cellClass, 'max-w-60 truncate text-ink-2')} title={entry.suppression.note ?? undefined}>{entry.suppression.note || '—'}</td>
                      <td className={cn(cellClass, 'pr-5 text-ink-2')}>{formatDate(entry.suppression.at ?? entry.consent.optedOutAt ?? entry.consent.at)}</td>
                    </tr>
                  ))}
            </tbody>
          </table>
          {manage && liftable.length > 0 && selected.size === 0 && (
            <p className="px-3 pt-3 text-[0.78125rem] text-muted">Tick do-not-contact entries to lift the block.</p>
          )}
        </div>
      )}

      {list.data && list.data.pagination.total > PAGE_SIZE && (
        <div className="px-5">
          <Pagination page={page} limit={PAGE_SIZE} total={list.data.pagination.total} totalPages={list.data.pagination.totalPages} onPageChange={(next) => update({ page: next > 1 ? String(next) : null })} itemLabel="entries" />
        </div>
      )}

      <ContactDrawer contactId={openId} onClose={() => setOpenId(null)} config={config} tags={config?.tags ?? []} />
      {dialog === 'add' && <AddNumbersDialog open onClose={() => setDialog(null)} brand={brand} config={config} />}
      {dialog === 'lift' && <LiftDialog open onClose={() => { setDialog(null); setSelected(new Set()) }} ids={[...selected]} />}
    </Card>
  )
}
