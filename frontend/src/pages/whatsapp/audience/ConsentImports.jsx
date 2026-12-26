import { useRef, useState } from 'react'
import { createConsentImport, downloadCsv, sendConsentRows, useConsentImport, useConsentImportAction, useConsentImports } from '../../../api/audience'
import { useAuth } from '../../../auth/useAuth'
import { AlertIcon, DownloadIcon, FileIcon, ShieldCheckIcon, UploadIcon } from '../../../components/icons'
import { useToast } from '../../../components/toast/useToast'
import { Alert } from '../../../components/ui/Alert'
import { Button } from '../../../components/ui/Button'
import { Card, CardHeader } from '../../../components/ui/Card'
import { Dialog } from '../../../components/ui/Dialog'
import { EmptyState } from '../../../components/ui/EmptyState'
import { FormField } from '../../../components/ui/FormField'
import { Input } from '../../../components/ui/Input'
import { Pagination } from '../../../components/ui/Pagination'
import { Pill } from '../../../components/ui/Pill'
import { Select } from '../../../components/ui/Select'
import { Skeleton } from '../../../components/ui/Skeleton'
import { Textarea } from '../../../components/ui/Textarea'
import { P } from '../../../constants/permissions'
import { saveFile } from '../../../lib/api'
import { cn } from '../../../lib/cn'
import { formatDateTime, plural } from '../../../lib/format'
import { readSpreadsheet } from '../../../lib/spreadsheet'
import { ColumnMapper } from '../../service/ColumnMapper'
import { findHeaderRow, guessMapping, rowsFrom } from '../../service/columnMapping'
import { cellClass, headClass, labelsFrom, number } from './audienceFormat'

const PAGE_SIZE = 25
const PHONE_HEADERS = ['phone', 'mobile', 'mobile no', 'mobile number', 'phone number', 'contact', 'contact number', 'whatsapp', 'whatsapp number', 'number', 'msisdn']
const DATE_HEADERS = ['date', 'at', 'when', 'created', 'created at', 'timestamp', 'time']

/** The columns of each kind of consent file, with the header names people use. */
const FIELDS = {
  opt_out: [
    { key: 'phone', label: 'Mobile number', required: true, headers: PHONE_HEADERS },
    { key: 'at', label: 'Opted out on', headers: ['opted out on', 'opted out at', 'unsubscribed on', 'unsubscribed at', 'opt out date', ...DATE_HEADERS] },
    { key: 'note', label: 'Note', headers: ['note', 'notes', 'reason', 'comment'] },
  ],
  opt_in: [
    { key: 'phone', label: 'Mobile number', required: true, headers: PHONE_HEADERS },
    { key: 'at', label: 'Opted in on', required: true, headers: ['opted in on', 'opted in at', 'consent date', 'subscribed on', 'opt in date', ...DATE_HEADERS] },
    { key: 'method', label: 'How they opted in', required: true, headers: ['how they opted in', 'method', 'opt in method', 'source', 'channel'] },
    { key: 'wording', label: 'Words they agreed to', required: true, headers: ['words they agreed to', 'wording', 'consent text', 'consent wording', 'text', 'checkbox text'] },
    { key: 'preTicked', label: 'Box was pre-ticked', required: true, headers: ['box was pre-ticked', 'pre-ticked', 'preticked', 'pre ticked', 'default checked'] },
    { key: 'reference', label: 'Reference id', headers: ['reference id', 'reference', 'ref', 'id', 'order id', 'submission id'] },
  ],
}

const IMPORT_STATUS = {
  checking: { label: 'Checking', tone: 'sky' },
  awaiting_approval: { label: 'Waiting for approval', tone: 'sun' },
  applying: { label: 'Applying', tone: 'sun' },
  completed: { label: 'Completed', tone: 'mint' },
  rejected: { label: 'Rejected', tone: 'rose' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
  failed: { label: 'Failed', tone: 'rose' },
}
const ROW_STATUS = {
  valid: { label: 'Ready', tone: 'mint' },
  invalid: { label: 'Invalid', tone: 'rose' },
  duplicate: { label: 'Duplicate', tone: 'peach' },
  blocked: { label: 'Opted out', tone: 'rose' },
}
const OUTCOME = {
  applied: 'Applied',
  unchanged: 'Already so',
  skipped_opted_out: 'Not applied: opted out',
  skipped_suppressed: 'Not applied: do not contact',
  failed: 'Failed',
}
const KIND_LABEL = { opt_out: 'Opt-outs', opt_in: 'Opt-ins' }

async function download(path, filename, toast) {
  try {
    const { blob } = await downloadCsv(path, filename)
    saveFile(blob, filename)
  } catch (error) {
    toast.error('Couldn’t download', error.message)
  }
}

function Counts({ counts, kind, done }) {
  const items = [
    ['Rows', counts.received, 'neutral'],
    ['Ready', counts.valid, 'mint'],
    ['Invalid', counts.invalid, 'rose'],
    ['Duplicates', counts.duplicate, 'peach'],
    ...(kind === 'opt_in' ? [['Opted out', counts.blocked, 'rose']] : []),
    ...(done
      ? [
          ['Applied', counts.applied, 'mint'],
          ['Already so', counts.unchanged, 'neutral'],
          ['Not applied', counts.skipped, 'rose'],
        ]
      : []),
  ]
  return (
    <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 xl:grid-cols-8">
      {items.map(([label, value, tone]) => (
        <div key={label} className="flex flex-col rounded-xl border border-line-soft bg-page/60 px-3.5 py-2.5">
          <span className="text-[0.75rem] font-semibold text-muted">{label}</span>
          <span className={cn('text-xl font-bold tabular-nums', tone === 'rose' && value > 0 && 'text-rose-ink')}>{number(value)}</span>
        </div>
      ))}
    </div>
  )
}

/** File → columns → check (in chunks, on the server) → submit. Opt-ins then wait for approval. */
function ConsentImportWizard({ kind, config, initialBrand, onDone }) {
  const toast = useToast()
  const fileInput = useRef(null)
  const fields = FIELDS[kind]
  const [step, setStep] = useState(0)
  const [brand, setBrand] = useState(initialBrand ?? '')
  const [origin, setOrigin] = useState(kind === 'opt_out' ? 'ConvertWay' : '')
  const [country, setCountry] = useState('IN')
  const [note, setNote] = useState('')
  const [file, setFile] = useState(null)
  const [sheetIndex, setSheetIndex] = useState(0)
  const [headerIndex, setHeaderIndex] = useState(0)
  const [mapping, setMapping] = useState({})
  const [problem, setProblem] = useState(null)
  const [reading, setReading] = useState(false)
  const [checking, setChecking] = useState(false)
  const [sent, setSent] = useState(0)
  const [importId, setImportId] = useState(null)
  const action = useConsentImportAction()
  const maxRows = config?.limits?.consentImportRows ?? 50000
  const chunk = config?.limits?.importChunk ?? 500
  const sheet = file?.sheets[sheetIndex]
  const rows = sheet ? rowsFrom(sheet.rows, headerIndex, mapping) : []
  const mapped = fields.filter((field) => field.required).every((field) => mapping[field.key] !== undefined)

  async function pick(event) {
    const chosen = event.target.files?.[0]
    event.target.value = ''
    if (!chosen) return
    setProblem(null)
    setReading(true)
    try {
      const result = await readSpreadsheet(chosen, { maxRows: maxRows + 11 })
      const first = result.sheets.findIndex((item) => item.rows.length > 1)
      if (first === -1) throw new Error('This file has no rows.')
      setFile(result)
      chooseSheet(result, first)
    } catch (error) {
      setProblem(error.message)
    } finally {
      setReading(false)
    }
  }

  function chooseSheet(result, index) {
    const header = findHeaderRow(result.sheets[index].rows, fields)
    setSheetIndex(index)
    setHeaderIndex(header)
    setMapping(guessMapping(result.sheets[index].rows[header] ?? [], fields))
  }

  async function check() {
    setProblem(null)
    if (rows.length === 0) return setProblem('No rows with values under the header row.')
    if (rows.length > maxRows) return setProblem(`At most ${number(maxRows)} rows per file. Split it and import the parts.`)
    setChecking(true)
    setStep(2)
    try {
      const created = await createConsentImport({
        kind,
        brand,
        origin: origin.trim(),
        fileName: file.name,
        totalRows: rows.length,
        defaultCountry: country,
        ...(note.trim() && { note: note.trim() }),
      })
      setImportId(created.id)
      for (let start = 0; start < rows.length; start += chunk) {
        await sendConsentRows(created.id, rows.slice(start, start + chunk))
        setSent(Math.min(rows.length, start + chunk))
      }
    } catch (error) {
      setProblem(error.message)
    } finally {
      setChecking(false)
    }
    return undefined
  }

  async function submit() {
    try {
      const result = await action.mutateAsync({ id: importId, action: 'submit' })
      toast.success(
        kind === 'opt_in' ? 'Sent for approval' : 'Opt-outs applied',
        kind === 'opt_in' ? 'Someone with approval rights must check it before anyone is opted in.' : `${number(result.import.counts.applied)} people opted out.`,
      )
      onDone(importId)
    } catch (error) {
      toast.error('Couldn’t submit', error.message)
    }
  }

  async function cancel() {
    if (importId) await action.mutateAsync({ id: importId, action: 'cancel' }).catch(() => {})
    onDone(null)
  }

  return (
    <Card className="gap-5">
      <CardHeader
        title={kind === 'opt_in' ? 'Import opt-ins with evidence' : 'Import opt-outs'}
        subtitle={
          kind === 'opt_in'
            ? 'Every row needs the date, how they opted in, the exact words they agreed to and whether the box was pre-ticked. A second person approves the file before anyone is opted in.'
            : 'For example ConvertWay unsubscribes. Applied straight away; nothing later undoes an opt-out except the person’s own “Yes” in WhatsApp.'
        }
      />
      {problem && <Alert>{problem}</Alert>}

      {step === 0 && (
        <div className="flex flex-col gap-5">
          <div className="grid gap-4 md:grid-cols-3">
            <FormField id="ci-brand" label="Brand" hint="Consent is per brand">
              <Select id="ci-brand" value={brand} onChange={(event) => setBrand(event.target.value)} data-autofocus>
                <option value="">Pick a brand</option>
                {(config?.brands ?? []).map((item) => (
                  <option key={item.key} value={item.key}>{item.label}</option>
                ))}
              </Select>
            </FormField>
            <FormField id="ci-origin" label="Where the file comes from" hint="For example ConvertWay, Shopify checkout">
              <Input id="ci-origin" value={origin} maxLength={60} onChange={(event) => setOrigin(event.target.value)} />
            </FormField>
            <FormField id="ci-country" label="Country code" hint="For numbers written without one">
              <Select id="ci-country" value={country} onChange={(event) => setCountry(event.target.value)}>
                {(config?.importCountries ?? [{ key: 'IN', label: 'India (+91)' }]).map((item) => (
                  <option key={item.key} value={item.key}>{item.label}</option>
                ))}
              </Select>
            </FormField>
          </div>
          <FormField id="ci-note" label="Note (optional)" hint={kind === 'opt_in' ? 'Where the evidence is kept, for the approver' : undefined}>
            <Input id="ci-note" value={note} maxLength={500} onChange={(event) => setNote(event.target.value)} />
          </FormField>
          {kind === 'opt_in' && (
            <Alert tone="info">
              Accepted methods: {(config?.optInMethods ?? []).map((method) => method.label).join(', ')}. Purchases, enquiries or chats on their own are not consent. Rows older than
              two years, pre-ticked boxes and wording that doesn’t mention WhatsApp and the brand are refused. People who opted out are never opted in by a file.
            </Alert>
          )}
          <div className="flex flex-col items-center gap-3 rounded-section border-2 border-dashed border-line px-6 py-8 text-center">
            <span className="flex size-12 items-center justify-center rounded-2xl bg-lavender text-lavender-ink"><FileIcon size={22} /></span>
            {file ? (
              <span className="flex flex-col">
                <span className="font-semibold">{file.name}</span>
                <span className="text-[0.8125rem] text-muted">{number(Math.max(0, file.sheets[sheetIndex].rows.length - 1))} rows</span>
              </span>
            ) : (
              <span className="text-[0.875rem] text-ink-2">An Excel (.xlsx) or CSV file. Up to {number(maxRows)} rows.</span>
            )}
            <input ref={fileInput} type="file" accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="sr-only" onChange={pick} aria-label="Choose a file" />
            <div className="flex flex-wrap justify-center gap-2">
              <Button variant="secondary" onClick={() => fileInput.current?.click()} loading={reading}>
                {!reading && <UploadIcon size={17} />} {file ? 'Choose another file' : 'Choose a file'}
              </Button>
              <Button variant="ghost" onClick={() => download(`/consent/imports/sample.csv?kind=${kind}`, `consent-${kind === 'opt_in' ? 'opt-in' : 'opt-out'}-sample.csv`, toast)}>
                <DownloadIcon size={17} /> Sample file
              </Button>
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => onDone(null)}>Cancel</Button>
            <Button disabled={!brand || !origin.trim() || !file} onClick={() => setStep(1)}>Next: columns</Button>
          </div>
        </div>
      )}

      {step === 1 && sheet && (
        <div className="flex flex-col gap-5">
          {file.sheets.length > 1 && (
            <FormField id="ci-sheet" label="Sheet">
              <Select id="ci-sheet" value={sheetIndex} onChange={(event) => chooseSheet(file, Number(event.target.value))} wrapperClassName="max-w-xs">
                {file.sheets.map((item, index) => (
                  <option key={item.name} value={index}>{item.name}</option>
                ))}
              </Select>
            </FormField>
          )}
          <p className="text-[0.84375rem] text-ink-2">Column names are on row {headerIndex + 1}. Match them to the fields. {number(rows.length)} rows with values.</p>
          <ColumnMapper fields={fields} header={sheet.rows[headerIndex] ?? []} sample={sheet.rows[headerIndex + 1]} mapping={mapping} onChange={setMapping} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setStep(0)}>Back</Button>
            <Button disabled={!mapped || rows.length === 0} onClick={check}>Check {number(rows.length)} rows</Button>
          </div>
        </div>
      )}

      {step === 2 && (
        <div className="flex flex-col gap-5">
          {checking ? (
            <div className="flex flex-col gap-1.5">
              <div role="progressbar" aria-valuenow={Math.round((sent / Math.max(1, rows.length)) * 100)} aria-valuemin={0} aria-valuemax={100} aria-label="Checking rows" className="h-2.5 w-full overflow-hidden rounded-full bg-page">
                <span className="block h-full rounded-full bg-accent transition-[width]" style={{ width: `${(sent / Math.max(1, rows.length)) * 100}%` }} />
              </div>
              <span className="text-[0.78125rem] text-muted">Checking {number(sent)} of {number(rows.length)} rows</span>
            </div>
          ) : (
            importId && <ImportBody id={importId} kind={kind} config={config} />
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="secondary" onClick={cancel} disabled={checking || action.isPending}>Cancel import</Button>
            <Button onClick={submit} loading={action.isPending} disabled={checking || !importId || Boolean(problem)}>
              {kind === 'opt_in' ? 'Send for approval' : 'Opt them out'}
            </Button>
          </div>
        </div>
      )}
    </Card>
  )
}

/** Counts and rows of one consent import (with a row filter). */
function ImportBody({ id, kind }) {
  const [status, setStatus] = useState('')
  const [page, setPage] = useState(1)
  const job = useConsentImport(id, { status: status || undefined, page, limit: PAGE_SIZE })
  if (job.isError) return <Alert>{job.error.message}</Alert>
  if (!job.data) return <Skeleton className="h-40 rounded-xl" />
  const doc = job.data.import
  const done = ['completed', 'failed'].includes(doc.status)
  return (
    <div className="flex flex-col gap-4">
      <Counts counts={doc.counts} kind={kind ?? doc.kind} done={done} />
      {doc.counts.blocked > 0 && (
        <Alert tone="warning">{plural(doc.counts.blocked, 'person', 'people')} in this file opted out of this brand’s marketing and won’t be imported: a file never reverses an opt-out.</Alert>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Select variant="filter" aria-label="Rows" value={status} onChange={(event) => { setStatus(event.target.value); setPage(1) }} className="h-10 text-[0.8125rem]" wrapperClassName="w-40">
          <option value="">Every row</option>
          <option value="valid">Ready</option>
          <option value="invalid">Invalid</option>
          <option value="duplicate">Duplicates</option>
          {(kind ?? doc.kind) === 'opt_in' && <option value="blocked">Opted out</option>}
        </Select>
      </div>
      <div className="overflow-auto rounded-xl border border-line-soft scrollbar-thin">
        <table aria-label="Rows" className={cn('w-full min-w-[40rem] border-separate border-spacing-0 text-left text-[0.8125rem]', job.isPlaceholderData && 'opacity-60')}>
          <thead>
            <tr>
              <th scope="col" className={cn(headClass, 'pl-4')}>Row</th>
              <th scope="col" className={headClass}>Mobile</th>
              <th scope="col" className={headClass}>Check</th>
              <th scope="col" className={cn(headClass, 'pr-4')}>Problems / result</th>
            </tr>
          </thead>
          <tbody>
            {job.data.rows.length === 0 ? (
              <tr><td colSpan={4} className={cn(cellClass, 'px-4 text-muted')}>No rows here.</td></tr>
            ) : (
              job.data.rows.map((row) => (
                <tr key={row.rowNumber}>
                  <td className={cn(cellClass, 'pl-4 text-muted tabular-nums')}>{row.rowNumber}</td>
                  <td className={cn(cellClass, 'whitespace-nowrap tabular-nums')}>{row.phone ?? '—'}</td>
                  <td className={cellClass}><Pill size="sm" tone={ROW_STATUS[row.status]?.tone ?? 'neutral'}>{ROW_STATUS[row.status]?.label ?? row.status}</Pill></td>
                  <td className={cn(cellClass, 'pr-4 text-ink-2')}>{row.outcome ? (OUTCOME[row.outcome] ?? row.outcome) : row.problems.join(' · ') || '—'}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      {job.data.pagination.total > PAGE_SIZE && (
        <Pagination page={page} limit={PAGE_SIZE} total={job.data.pagination.total} totalPages={job.data.pagination.totalPages} onPageChange={setPage} itemLabel="rows" />
      )}
    </div>
  )
}

/** One import, opened from the list: its rows, and approve / reject / cancel. */
function ImportDialog({ id, onClose, config }) {
  const { can } = useAuth()
  const toast = useToast()
  const labels = labelsFrom(config)
  const job = useConsentImport(id, { limit: 1 })
  const action = useConsentImportAction()
  const [rejecting, setRejecting] = useState(false)
  const [note, setNote] = useState('')
  const doc = job.data?.import
  const waiting = doc?.status === 'awaiting_approval'
  const approver = can(P.AUDIENCE_CONSENT_APPROVE) && waiting && !doc?.ownImport

  async function run(name, body, message) {
    try {
      await action.mutateAsync({ id, action: name, body })
      toast.success(message)
      onClose()
    } catch (error) {
      toast.error('Couldn’t do that', error.message)
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      size="xl"
      busy={action.isPending}
      title={doc ? `${KIND_LABEL[doc.kind]} · ${doc.fileName}` : 'Consent import'}
      description={doc ? `${labels.brand(doc.brand)} · from ${doc.origin} · by ${doc.createdBy.name ?? 'someone'}, ${formatDateTime(doc.createdAt)}` : undefined}
      footer={
        doc && (
          <>
            {['completed', 'failed'].includes(doc.status) && (
              <Button variant="ghost" onClick={() => download(`/consent/imports/${id}/report.csv`, `consent-import-${id}.csv`, toast)}>
                <DownloadIcon size={17} /> Report
              </Button>
            )}
            {doc.ownImport && ['checking', 'awaiting_approval'].includes(doc.status) && (
              <Button variant="secondary" onClick={() => run('cancel', undefined, 'Import cancelled')} loading={action.isPending}>Cancel import</Button>
            )}
            {approver && !rejecting && (
              <>
                <Button variant="secondary" onClick={() => setRejecting(true)}>Reject</Button>
                <Button onClick={() => run('approve', note.trim() ? { note: note.trim() } : {}, 'Approved: opt-ins applied')} loading={action.isPending}>Approve and apply</Button>
              </>
            )}
            {approver && rejecting && (
              <>
                <Button variant="secondary" onClick={() => setRejecting(false)}>Back</Button>
                <Button variant="danger" disabled={!note.trim()} onClick={() => run('reject', { note: note.trim() }, 'Import rejected')} loading={action.isPending}>Reject import</Button>
              </>
            )}
            <Button variant="secondary" onClick={onClose}>Close</Button>
          </>
        )
      }
    >
      {!doc ? (
        <Skeleton className="h-48 rounded-xl" />
      ) : (
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center gap-2">
            <Pill tone={IMPORT_STATUS[doc.status]?.tone ?? 'neutral'}>{IMPORT_STATUS[doc.status]?.label ?? doc.status}</Pill>
            {doc.reviewedBy && <span className="text-[0.8125rem] text-muted">Reviewed by {doc.reviewedBy.name} · {formatDateTime(doc.reviewedAt)}</span>}
          </div>
          {doc.note && <p className="text-[0.84375rem] text-ink-2">Note: “{doc.note}”</p>}
          {doc.reviewNote && <p className="text-[0.84375rem] text-ink-2">Review: “{doc.reviewNote}”</p>}
          {doc.error && <Alert>{doc.error}</Alert>}
          {waiting && doc.ownImport && <Alert tone="info">Waiting for someone else to approve it: you can’t approve your own file.</Alert>}
          {approver && (
            <Alert tone="warning">
              Check the evidence before approving: where the file came from, that every row is a real opt-in for {labels.brand(doc.brand)} on WhatsApp, and that the words
              match what people saw. Approving opts in {number(doc.counts.valid)} people (minus anyone who opts out or is blocked meanwhile).
            </Alert>
          )}
          {(approver || rejecting) && (
            <FormField id="review-note" label={rejecting ? 'Why it is rejected' : 'Note (optional)'}>
              <Textarea id="review-note" rows={2} maxLength={500} value={note} onChange={(event) => setNote(event.target.value)} />
            </FormField>
          )}
          <ImportBody id={id} kind={doc.kind} config={config} />
        </div>
      )}
    </Dialog>
  )
}

/** Audience → Consent → Consent imports: opt-out files, opt-in files with evidence, and approvals. */
export function ConsentImports({ brand, config, params, update }) {
  const { can } = useAuth()
  const labels = labelsFrom(config)
  const page = Number(params.get('page') ?? 1)
  const status = params.get('status') ?? ''
  const imports = useConsentImports({ brand: brand || undefined, status: status || undefined, page, limit: PAGE_SIZE })
  const [wizard, setWizard] = useState(null)
  const [openId, setOpenId] = useState(null)
  const list = imports.data?.imports ?? []

  if (wizard) {
    return (
      <ConsentImportWizard
        kind={wizard}
        config={config}
        initialBrand={brand}
        onDone={(id) => {
          setWizard(null)
          if (id) setOpenId(id)
        }}
      />
    )
  }

  return (
    <Card className="min-w-0 gap-4 px-0 pt-4 pb-3">
      <div className="flex flex-wrap items-center gap-2 px-5">
        <Select variant="filter" aria-label="Status" value={status} onChange={(event) => update({ status: event.target.value || null, page: null })} className="h-11 text-[0.8125rem]" wrapperClassName="w-52">
          <option value="">Any status</option>
          {Object.entries(IMPORT_STATUS).map(([key, info]) => (
            <option key={key} value={key}>{info.label}</option>
          ))}
        </Select>
        {can(P.AUDIENCE_CONSENT_IMPORT) && (
          <span className="flex flex-wrap gap-2 sm:ml-auto">
            <Button variant="secondary" className="h-11" onClick={() => setWizard('opt_out')}><UploadIcon size={17} /> Import opt-outs</Button>
            <Button className="h-11" onClick={() => setWizard('opt_in')}><UploadIcon size={17} /> Import opt-ins</Button>
          </span>
        )}
      </div>
      <p className="px-5 text-[0.8125rem] text-muted">
        Opt-out files apply at once. Opt-in files need evidence on every row and a second person’s approval; an opt-out always wins over them.
      </p>
      {imports.isError ? (
        <EmptyState icon={AlertIcon} tone="rose" title="Can’t load the imports" description={imports.error.message} />
      ) : imports.data && list.length === 0 ? (
        <EmptyState icon={ShieldCheckIcon} tone="mint" title="No consent imports" description="Import ConvertWay unsubscribes, or opt-ins you have evidence for." />
      ) : (
        <div className="overflow-auto px-2 scrollbar-thin">
          <table aria-label="Consent imports" className={cn('w-full min-w-[52rem] border-separate border-spacing-0 text-left text-[0.84375rem]', imports.isPlaceholderData && 'opacity-60')}>
            <thead>
              <tr>
                <th scope="col" className={cn(headClass, 'pl-5')}>File</th>
                {!brand && <th scope="col" className={headClass}>Brand</th>}
                <th scope="col" className={headClass}>Kind</th>
                <th scope="col" className={headClass}>Status</th>
                <th scope="col" className={cn(headClass, 'text-right')}>Rows</th>
                <th scope="col" className={cn(headClass, 'pr-5')}>By</th>
              </tr>
            </thead>
            <tbody>
              {!imports.data
                ? Array.from({ length: 4 }, (_, index) => (
                    <tr key={index}><td colSpan={6} className={cn(cellClass, 'px-5')}><Skeleton className="h-5 rounded-md" /></td></tr>
                  ))
                : list.map((item) => (
                    <tr key={item.id} className="group hover:bg-page">
                      <td className={cn(cellClass, 'pl-5')}>
                        <button type="button" onClick={() => setOpenId(item.id)} className="block cursor-pointer text-left font-semibold group-hover:text-accent-ink">{item.fileName}</button>
                        <span className="text-[0.78125rem] text-muted">from {item.origin}</span>
                      </td>
                      {!brand && <td className={cn(cellClass, 'text-ink-2')}>{labels.brand(item.brand)}</td>}
                      <td className={cellClass}><Pill size="sm" tone={item.kind === 'opt_in' ? 'mint' : 'rose'}>{KIND_LABEL[item.kind]}</Pill></td>
                      <td className={cellClass}>
                        <Pill size="sm" tone={IMPORT_STATUS[item.status]?.tone ?? 'neutral'}>{IMPORT_STATUS[item.status]?.label ?? item.status}</Pill>
                        {item.status === 'awaiting_approval' && !item.ownImport && can(P.AUDIENCE_CONSENT_APPROVE) && <span className="block text-[0.75rem] font-semibold text-accent-ink">Needs your review</span>}
                      </td>
                      <td className={cn(cellClass, 'text-right tabular-nums')}>
                        {number(item.counts.valid ?? 0)} / {number(item.totalRows)}
                        {item.counts.applied > 0 && <span className="block text-[0.75rem] text-muted">{number(item.counts.applied)} applied</span>}
                      </td>
                      <td className={cn(cellClass, 'pr-5 text-ink-2')}>
                        {item.createdBy.name}
                        <span className="block text-[0.75rem] text-muted">{formatDateTime(item.createdAt)}</span>
                      </td>
                    </tr>
                  ))}
            </tbody>
          </table>
        </div>
      )}
      {imports.data && imports.data.pagination.total > PAGE_SIZE && (
        <div className="px-5">
          <Pagination page={page} limit={PAGE_SIZE} total={imports.data.pagination.total} totalPages={imports.data.pagination.totalPages} onPageChange={(next) => update({ page: next > 1 ? String(next) : null })} itemLabel="imports" />
        </div>
      )}
      {openId && <ImportDialog id={openId} onClose={() => setOpenId(null)} config={config} />}
    </Card>
  )
}
