import { useRef, useState } from 'react'
import {
  createImport,
  downloadCsv,
  sendImportRows,
  useAudienceImport,
  useAudienceImports,
  useAudienceSegments,
  useCancelImport,
  useCommitImport,
} from '../../../api/audience'
import { useAuth } from '../../../auth/useAuth'
import { AlertIcon, CheckCircleIcon, DownloadIcon, FileIcon, UploadIcon } from '../../../components/icons'
import { useToast } from '../../../components/toast/useToast'
import { Alert } from '../../../components/ui/Alert'
import { Button } from '../../../components/ui/Button'
import { Card, CardHeader } from '../../../components/ui/Card'
import { Checkbox } from '../../../components/ui/Checkbox'
import { ConfirmDialog } from '../../../components/ui/ConfirmDialog'
import { EmptyState } from '../../../components/ui/EmptyState'
import { FormField } from '../../../components/ui/FormField'
import { Pagination } from '../../../components/ui/Pagination'
import { Pill } from '../../../components/ui/Pill'
import { Select } from '../../../components/ui/Select'
import { Skeleton } from '../../../components/ui/Skeleton'
import { P } from '../../../constants/permissions'
import { saveFile } from '../../../lib/api'
import { cn } from '../../../lib/cn'
import { formatDateTime } from '../../../lib/format'
import { readSpreadsheet } from '../../../lib/spreadsheet'
import { focusRing } from '../../../lib/styles'
import { ColumnMapper } from '../../service/ColumnMapper'
import { findHeaderRow, guessMapping, rowsFrom } from '../../service/columnMapping'
import { TagPill } from './audienceBits'
import { cellClass, headClass, labelsFrom, number } from './audienceFormat'

/** Our columns, with the header names people use (for the first guess). */
const FIELDS = [
  { key: 'phone', label: 'Mobile number', required: true, headers: ['phone', 'mobile', 'mobile no', 'mobile number', 'phone number', 'contact', 'contact no', 'contact number', 'whatsapp', 'whatsapp number', 'cell', 'number'] },
  { key: 'name', label: 'Name', headers: ['name', 'customer', 'customer name', 'full name', 'contact name', 'client name'] },
  { key: 'city', label: 'City', headers: ['city', 'town', 'district', 'location'] },
  { key: 'state', label: 'State', headers: ['state', 'province', 'region'] },
  { key: 'tags', label: 'Tags (comma separated)', headers: ['tags', 'tag', 'labels', 'groups'] },
]

const STATUS_INFO = {
  checking: { label: 'Checking', tone: 'sky' },
  ready: { label: 'Ready', tone: 'sky' },
  importing: { label: 'Importing', tone: 'sun' },
  completed: { label: 'Completed', tone: 'mint' },
  failed: { label: 'Failed', tone: 'rose' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
}
const STEPS = ['File', 'Columns', 'Check', 'Import']

function Steps({ step }) {
  return (
    <ol className="flex flex-wrap items-center gap-2 text-[0.8125rem]" aria-label="Import steps">
      {STEPS.map((label, index) => (
        <li key={label} aria-current={index === step ? 'step' : undefined} className="flex items-center gap-2">
          <span
            className={cn(
              'flex size-6 items-center justify-center rounded-full text-[0.75rem] font-bold',
              index < step ? 'bg-mint text-mint-ink' : index === step ? 'bg-accent text-white' : 'bg-page text-muted',
            )}
          >
            {index + 1}
          </span>
          <span className={cn('font-semibold', index === step ? 'text-ink' : 'text-muted')}>{label}</span>
          {index < STEPS.length - 1 && <span aria-hidden="true" className="h-px w-6 bg-line" />}
        </li>
      ))}
    </ol>
  )
}

function Progress({ value, label }) {
  const pct = Math.round(Math.min(1, Math.max(0, value)) * 100)
  return (
    <div className="flex flex-col gap-1.5">
      <div role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={label} className="h-2.5 w-full overflow-hidden rounded-full bg-page">
        <span className="block h-full rounded-full bg-accent transition-[width]" style={{ width: `${pct}%` }} />
      </div>
      <span className="text-[0.78125rem] text-muted">{label} · {pct}%</span>
    </div>
  )
}

function CountGrid({ counts }) {
  const items = [
    ['Rows read', counts.received, 'neutral'],
    ['Ready', counts.valid, 'mint'],
    ['New contacts', counts.new, 'lavender'],
    ['Already known', counts.existing, 'sky'],
    ['Invalid', counts.invalid, 'rose'],
    ['Duplicates in the file', counts.duplicate, 'peach'],
  ]
  return (
    <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
      {items.map(([label, value, tone]) => (
        <div key={label} className="flex flex-col rounded-xl border border-line-soft bg-page/60 px-3.5 py-2.5">
          <span className="text-[0.75rem] font-semibold text-muted">{label}</span>
          <span className={cn('text-xl font-bold tabular-nums', tone === 'rose' && value > 0 && 'text-rose-ink')}>{number(value)}</span>
        </div>
      ))}
    </div>
  )
}

async function download(path, filename, toast) {
  try {
    const { blob } = await downloadCsv(path, filename)
    saveFile(blob, filename)
  } catch (error) {
    toast.error('Couldn’t download', error.message)
  }
}

/** The columns not matched to one of our fields, by name: [{ index, name }]. */
function otherColumns(header, mapping, maxName) {
  const used = new Set(Object.values(mapping).filter((index) => index !== undefined && index !== null && index !== ''))
  const seen = new Set()
  return header.flatMap((cell, index) => {
    const name = String(cell ?? '').trim().slice(0, maxName)
    if (!name || used.has(index) || seen.has(name)) return []
    seen.add(name)
    return [{ index, name }]
  })
}

/**
 * File → columns → check (rows sent in chunks, checked on the server) → import. `onDone(import)`
 * gets the finished import, or nothing when it was cancelled. `fixedBrand`: from a campaign, whose
 * brand it is.
 */
export function ImportWizard({ config, initialBrand, fixedBrand = false, onDone }) {
  const { can } = useAuth()
  const toast = useToast()
  const fileInput = useRef(null)
  const [step, setStep] = useState(0)
  const [brand, setBrand] = useState(initialBrand ?? '')
  const [country, setCountry] = useState('IN')
  const [file, setFile] = useState(null)
  const [sheetIndex, setSheetIndex] = useState(0)
  const [mapping, setMapping] = useState({})
  const [headerIndex, setHeaderIndex] = useState(0)
  const [kept, setKept] = useState([])
  const [tags, setTags] = useState([])
  const [segment, setSegment] = useState('')
  const [consent, setConsent] = useState('none')
  const [reading, setReading] = useState(false)
  const [problem, setProblem] = useState(null)
  const [importId, setImportId] = useState(null)
  const [sent, setSent] = useState(0)
  const [checking, setChecking] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const segments = useAudienceSegments({ brand, type: 'static', limit: 100, sort: 'name' }, { enabled: Boolean(brand) })
  const job = useAudienceImport(importId)
  const commit = useCommitImport()
  const cancel = useCancelImport()
  const maxRows = config?.limits?.importRows ?? 50000
  const chunk = config?.limits?.importChunk ?? 500
  const brandTags = (config?.tags ?? []).filter((tag) => tag.brand === brand && !tag.archived)
  const sheet = file?.sheets[sheetIndex]
  const rows = sheet ? rowsFrom(sheet.rows, headerIndex, mapping) : []
  const maxColumns = config?.limits?.importColumns ?? 10
  const others = sheet ? otherColumns(sheet.rows[headerIndex] ?? [], mapping, 60) : []
  const columns = others.filter((column) => kept.includes(column.name)).slice(0, maxColumns)

  async function pick(event) {
    const chosen = event.target.files?.[0]
    event.target.value = ''
    if (!chosen) return
    setProblem(null)
    setReading(true)
    try {
      // One more than allowed, so a too-long file is noticed.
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
    const rowsOfSheet = result.sheets[index].rows
    const header = findHeaderRow(rowsOfSheet, FIELDS)
    setSheetIndex(index)
    setHeaderIndex(header)
    setKept([])
    setMapping(guessMapping(rowsOfSheet[header] ?? [], FIELDS))
  }

  /** A row's kept columns: { name: value }. */
  function valuesOf(row) {
    const cells = sheet.rows[row.rowNumber - 1] ?? []
    return Object.fromEntries(
      columns.map(({ name, index }) => [name, String(cells[index] ?? '').trim().slice(0, 2000)]).filter(([, value]) => value),
    )
  }

  async function check() {
    setProblem(null)
    if (rows.length === 0) return setProblem('No rows with values under the header row.')
    if (rows.length > maxRows) return setProblem(`Import at most ${number(maxRows)} rows at a time. Split the file and import the parts.`)
    setChecking(true)
    setStep(2)
    try {
      const created = await createImport({
        brand,
        fileName: file.name,
        totalRows: rows.length,
        defaultCountry: country,
        fields: Object.keys(mapping).filter((key) => mapping[key] !== undefined),
        columns: columns.map((column) => column.name),
        options: { tags, ...(segment ? { segment } : {}), consent },
      })
      setImportId(created.id)
      for (let start = 0; start < rows.length; start += chunk) {
        const part = rows.slice(start, start + chunk)
        await sendImportRows(created.id, columns.length ? part.map((row) => ({ ...row, columns: valuesOf(row) })) : part)
        setSent(Math.min(rows.length, start + chunk))
      }
      await job.refetch()
    } catch (error) {
      setProblem(error.message)
    } finally {
      setChecking(false)
    }
    return undefined
  }

  async function runImport() {
    setConfirm(false)
    try {
      await commit.mutateAsync(importId)
      setStep(3)
      await job.refetch()
    } catch (error) {
      toast.error('Couldn’t start the import', error.message)
    }
  }

  async function cancelIt() {
    try {
      if (importId && ['checking', 'ready'].includes(job.data?.import.status ?? 'checking')) await cancel.mutateAsync(importId)
    } catch {
      // already closed: nothing to cancel
    }
    onDone()
  }

  const counts = job.data?.import.counts ?? {}
  const status = job.data?.import.status
  const finished = status === 'completed' || status === 'failed'
  const mapped = mapping.phone !== undefined

  return (
    <Card className="gap-5">
      <CardHeader
        title="Import contacts"
        subtitle="Adds people to the audience of one brand. Nobody is opted in by an import, and no leads are created."
        action={<Steps step={step} />}
      />

      {problem && <Alert>{problem}</Alert>}

      {step === 0 && (
        <div className="flex flex-col gap-5">
          <div className="grid gap-4 md:grid-cols-3">
            <FormField id="import-brand" label="Brand" hint="Every row goes to this brand">
              <Select id="import-brand" value={brand} disabled={fixedBrand} onChange={(event) => { setBrand(event.target.value); setTags([]); setSegment('') }} data-autofocus>
                <option value="">Pick a brand</option>
                {(config?.brands ?? []).map((item) => (
                  <option key={item.key} value={item.key}>{item.label}</option>
                ))}
              </Select>
            </FormField>
            <FormField id="import-country" label="Country code" hint="For numbers written without one">
              <Select id="import-country" value={country} onChange={(event) => setCountry(event.target.value)}>
                {(config?.importCountries ?? [{ key: 'IN', label: 'India (+91)' }]).map((item) => (
                  <option key={item.key} value={item.key}>{item.label}</option>
                ))}
              </Select>
            </FormField>
            <FormField id="import-consent" label="These people are" hint={consent === 'opt_out' ? 'Every number is opted out and put on the do-not-contact list' : 'Consent stays as it is (Unknown for new people)'}>
              <Select id="import-consent" value={consent} onChange={(event) => setConsent(event.target.value)}>
                <option value="none">Contacts (consent unchanged)</option>
                {can(P.AUDIENCE_SUPPRESSION_MANAGE) && <option value="opt_out">A do-not-contact list</option>}
              </Select>
            </FormField>
          </div>

          {brand && (
            <div className="grid gap-4 md:grid-cols-2">
              <fieldset className="flex flex-col gap-2">
                <legend className="mb-1 text-[0.8125rem] font-semibold text-ink-2">Tag everyone in the file (optional)</legend>
                {brandTags.length === 0 ? (
                  <span className="text-[0.8125rem] text-muted">No tags for this brand yet.</span>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {brandTags.map((tag) => (
                      <label key={tag.id} className="flex cursor-pointer items-center gap-1.5">
                        <Checkbox checked={tags.includes(tag.id)} disabled={!tags.includes(tag.id) && tags.length >= 10} onChange={() => setTags(tags.includes(tag.id) ? tags.filter((item) => item !== tag.id) : [...tags, tag.id])} />
                        <TagPill tag={tag} />
                      </label>
                    ))}
                  </div>
                )}
              </fieldset>
              <FormField id="import-segment" label="Add everyone to a static segment (optional)">
                <Select id="import-segment" value={segment} onChange={(event) => setSegment(event.target.value)}>
                  <option value="">No segment</option>
                  {(segments.data?.segments ?? []).map((item) => (
                    <option key={item.id} value={item.id}>{item.name}</option>
                  ))}
                </Select>
              </FormField>
            </div>
          )}

          <div className="flex flex-col items-center gap-3 rounded-section border-2 border-dashed border-line px-6 py-8 text-center">
            <span className="flex size-12 items-center justify-center rounded-2xl bg-lavender text-lavender-ink"><FileIcon size={22} /></span>
            {file ? (
              <span className="flex flex-col">
                <span className="font-semibold">{file.name}</span>
                <span className="text-[0.8125rem] text-muted">{file.sheets.length > 1 ? `${file.sheets.length} sheets` : `${number(Math.max(0, file.sheets[sheetIndex].rows.length - 1))} rows`}</span>
              </span>
            ) : (
              <span className="text-[0.875rem] text-ink-2">An Excel (.xlsx) or CSV file with a mobile number column. Up to {number(maxRows)} rows.</span>
            )}
            <input ref={fileInput} type="file" accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="sr-only" onChange={pick} aria-label="Choose a file" />
            <div className="flex flex-wrap justify-center gap-2">
              <Button variant="secondary" onClick={() => fileInput.current?.click()} loading={reading}>
                {!reading && <UploadIcon size={17} />} {file ? 'Choose another file' : 'Choose a file'}
              </Button>
              <Button variant="ghost" onClick={() => download('/imports/sample.csv', 'audience-import-sample.csv', toast)}>
                <DownloadIcon size={17} /> Sample file
              </Button>
            </div>
          </div>

          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => onDone()}>Cancel</Button>
            <Button disabled={!brand || !file} onClick={() => setStep(1)}>Next: columns</Button>
          </div>
        </div>
      )}

      {step === 1 && sheet && (
        <div className="flex flex-col gap-5">
          {file.sheets.length > 1 && (
            <FormField id="import-sheet" label="Sheet">
              <Select id="import-sheet" value={sheetIndex} onChange={(event) => chooseSheet(file, Number(event.target.value))} wrapperClassName="max-w-xs">
                {file.sheets.map((item, index) => (
                  <option key={item.name} value={index}>{item.name} ({number(item.rows.length)} rows)</option>
                ))}
              </Select>
            </FormField>
          )}
          <p className="text-[0.84375rem] text-ink-2">
            Column names are on row {headerIndex + 1}. Match them to our fields: only the mobile number is needed. {number(rows.length)} rows with values.
          </p>
          <ColumnMapper fields={FIELDS} header={sheet.rows[headerIndex] ?? []} sample={sheet.rows[headerIndex + 1]} mapping={mapping} onChange={setMapping} />
          {others.length > 0 && consent !== 'opt_out' && (
            <fieldset className="flex flex-col gap-2 rounded-xl border border-line-soft p-4">
              <legend className="px-1 text-[0.8125rem] font-semibold text-ink-2">Keep other columns for a campaign (optional)</legend>
              <p className="text-[0.8125rem] text-muted">
                A campaign to this file can use them in its message, such as a coupon code or a visit date. Up to {maxColumns}, stored encrypted and deleted after {config?.limits?.importColumnDays ?? 30} days.
              </p>
              <div className="flex flex-wrap gap-x-5 gap-y-2">
                {others.map(({ name }) => {
                  const on = columns.some((column) => column.name === name)
                  return (
                    <label key={name} className="flex cursor-pointer items-center gap-2 text-[0.84375rem]">
                      <Checkbox checked={on} disabled={!on && columns.length >= maxColumns} onChange={() => setKept(on ? kept.filter((item) => item !== name) : [...columns.map((column) => column.name), name])} />
                      <span className="max-w-48 truncate" title={name}>{name}</span>
                    </label>
                  )
                })}
              </div>
            </fieldset>
          )}
          {mapped && (
            <div className="overflow-auto rounded-xl border border-line-soft scrollbar-thin">
              <table aria-label="First rows" className="w-full border-separate border-spacing-0 text-left text-[0.8125rem]">
                <thead>
                  <tr>
                    <th scope="col" className={cn(headClass, 'pl-4')}>Row</th>
                    {FIELDS.filter((field) => mapping[field.key] !== undefined).map((field) => (
                      <th key={field.key} scope="col" className={headClass}>{field.label}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.slice(0, 5).map((row) => (
                    <tr key={row.rowNumber}>
                      <td className={cn(cellClass, 'pl-4 text-muted tabular-nums')}>{row.rowNumber}</td>
                      {FIELDS.filter((field) => mapping[field.key] !== undefined).map((field) => (
                        <td key={field.key} className={cn(cellClass, 'max-w-48 truncate')}>{row[field.key] ?? ''}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setStep(0)}>Back</Button>
            <Button disabled={!mapped || rows.length === 0} onClick={check}>Check {number(rows.length)} rows</Button>
          </div>
        </div>
      )}

      {step === 2 && (
        <div className="flex flex-col gap-5">
          {checking ? (
            <Progress value={rows.length ? sent / rows.length : 0} label={`Checking ${number(sent)} of ${number(rows.length)} rows`} />
          ) : (
            job.data && (
              <>
                <CountGrid counts={counts} />
                {counts.warnings > 0 && <Alert tone="warning">{number(counts.warnings)} rows have a warning (for example a landline, which can’t get WhatsApp, or an unknown tag). They are still imported.</Alert>}
                {consent === 'opt_out' ? (
                  <Alert tone="warning">All {number(counts.valid)} numbers will be opted out and put on the do-not-contact list for this brand.</Alert>
                ) : (
                  <Alert tone="info">Imported people are not opted in. Record consent separately, with evidence, when they agree to WhatsApp messages.</Alert>
                )}
                {job.data.problems.length > 0 && (
                  <div className="flex flex-col gap-2">
                    <h3 className="text-[0.8125rem] font-semibold">Rows that won’t be imported {counts.invalid + counts.duplicate > job.data.problems.length && `(first ${job.data.problems.length})`}</h3>
                    <ul className="flex max-h-60 flex-col overflow-auto rounded-xl border border-line-soft text-[0.8125rem] scrollbar-thin">
                      {job.data.problems.map((row) => (
                        <li key={row.rowNumber} className="flex gap-3 border-b border-line-soft px-3.5 py-2 last:border-0">
                          <span className="w-14 flex-none text-muted tabular-nums">Row {row.rowNumber}</span>
                          <span className="min-w-0 flex-1">{row.problems.join(' · ')}</span>
                          <Pill size="sm" tone={row.status === 'duplicate' ? 'peach' : 'rose'}>{row.status === 'duplicate' ? 'Duplicate' : 'Invalid'}</Pill>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </>
            )
          )}
          <div className="flex flex-wrap justify-end gap-2">
            {importId && !checking && (
              <Button variant="ghost" onClick={() => download(`/imports/${importId}/report.csv`, 'audience-import-check.csv', toast)}>
                <DownloadIcon size={17} /> Row report
              </Button>
            )}
            <Button variant="secondary" onClick={cancelIt} disabled={checking}>Cancel import</Button>
            <Button disabled={checking || !counts.valid || Boolean(problem)} loading={commit.isPending} onClick={() => setConfirm(true)}>
              Import {number(counts.valid)} contacts
            </Button>
          </div>
        </div>
      )}

      {step === 3 && (
        <div className="flex flex-col gap-5">
          {!finished ? (
            <Progress value={counts.valid ? (counts.imported ?? 0) / counts.valid : 0} label={`Importing ${number(counts.imported ?? 0)} of ${number(counts.valid)}`} />
          ) : status === 'completed' ? (
            <div className="flex items-start gap-3 rounded-xl bg-mint px-4 py-3 text-mint-ink">
              <CheckCircleIcon size={20} />
              <span className="text-[0.875rem] font-semibold">
                {number(counts.imported)} contacts imported{counts.failed ? `, ${number(counts.failed)} failed` : ''}. They show on All contacts now.
              </span>
            </div>
          ) : (
            <Alert>The import stopped: {job.data?.import.error ?? 'unknown error'}. Rows already done are kept.</Alert>
          )}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => download(`/imports/${importId}/report.csv`, 'audience-import-report.csv', toast)}>
              <DownloadIcon size={17} /> Row report
            </Button>
            <Button onClick={() => onDone(status === 'completed' ? job.data.import : undefined)} disabled={!finished}>Done</Button>
          </div>
        </div>
      )}

      <ConfirmDialog open={confirm} onClose={() => setConfirm(false)} onConfirm={runImport} busy={commit.isPending} title={`Import ${number(counts.valid)} contacts into ${labelsFrom(config).brand(brand)}?`} confirmLabel="Import">
        {consent === 'opt_out'
          ? 'They will be opted out and put on the do-not-contact list.'
          : `${number(counts.new)} new and ${number(counts.existing)} already known. Names and places fill in only where the CRM has none. Nobody is opted in.`}
      </ConfirmDialog>
    </Card>
  )
}

export function ImportsTab({ brand, config, params, update }) {
  const { can } = useAuth()
  const toast = useToast()
  const [wizard, setWizard] = useState(false)
  const page = Number(params.get('page') ?? 1)
  const list = useAudienceImports({ brand: brand || undefined, page, limit: 20 }, { enabled: !wizard })
  const labels = labelsFrom(config)
  const imports = list.data?.imports ?? []

  if (wizard) return <ImportWizard config={config} initialBrand={brand} onDone={() => setWizard(false)} />

  return (
    <Card className="min-w-0 gap-4 px-0 pt-4 pb-3">
      <div className="flex flex-wrap items-center gap-2 px-5">
        <div className="flex flex-col">
          <h2 className="text-[1.0625rem] font-bold">Imports</h2>
          <span className="text-[0.8125rem] text-muted">Contact lists from Excel or CSV. Kept with who imported them and a row report.</span>
        </div>
        <span className="ml-auto flex gap-2">
          <Button variant="ghost" onClick={() => download('/imports/sample.csv', 'audience-import-sample.csv', toast)}>
            <DownloadIcon size={17} /> Sample file
          </Button>
          {can(P.AUDIENCE_IMPORT) && (
            <Button onClick={() => setWizard(true)}>
              <UploadIcon size={18} /> Import contacts
            </Button>
          )}
        </span>
      </div>

      {list.isError ? (
        <EmptyState icon={AlertIcon} tone="rose" title="Can’t load imports" description={list.error.message} />
      ) : list.data && imports.length === 0 ? (
        <EmptyState icon={UploadIcon} title="No imports yet" description="Import a list of mobile numbers (with names, cities and tags if you have them). Imports never opt anyone in." />
      ) : (
        <div className="overflow-auto px-2 scrollbar-thin">
          <table aria-label="Imports" className="w-full min-w-[56rem] border-separate border-spacing-0 text-left text-[0.84375rem]">
            <thead>
              <tr>
                {['File', 'Brand', 'Status', 'Imported', 'Not imported', 'By', 'When', ''].map((label, index) => (
                  <th key={label || index} scope="col" className={cn(headClass, index === 0 && 'pl-5', index === 7 && 'pr-5')}>{label || <span className="sr-only">Report</span>}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {!list.data
                ? Array.from({ length: 4 }, (_, index) => (
                    <tr key={index}><td colSpan={8} className={cn(cellClass, 'px-5')}><Skeleton className="h-5 rounded-md" /></td></tr>
                  ))
                : imports.map((item) => (
                    <tr key={item.id} className="hover:bg-page">
                      <td className={cn(cellClass, 'pl-5')}>
                        <span className="block max-w-64 truncate font-semibold" title={item.fileName}>{item.fileName}</span>
                        <span className="text-[0.78125rem] text-muted">
                          {number(item.totalRows)} rows{item.options.consent === 'opt_out' && ' · do-not-contact list'}
                        </span>
                      </td>
                      <td className={cn(cellClass, 'text-ink-2')}>{labels.brand(item.brand)}</td>
                      <td className={cellClass}><Pill size="sm" tone={STATUS_INFO[item.status]?.tone}>{STATUS_INFO[item.status]?.label ?? item.status}</Pill></td>
                      <td className={cn(cellClass, 'tabular-nums')}>{item.status === 'completed' ? number(item.counts.imported) : '—'}</td>
                      <td className={cn(cellClass, 'text-ink-2 tabular-nums')}>{number((item.counts.invalid ?? 0) + (item.counts.duplicate ?? 0) + (item.counts.failed ?? 0))}</td>
                      <td className={cn(cellClass, 'text-ink-2')}>{item.createdBy?.name ?? '—'}</td>
                      <td className={cn(cellClass, 'text-ink-2')}>{formatDateTime(item.createdAt)}</td>
                      <td className={cn(cellClass, 'pr-5 text-right')}>
                        {['completed', 'failed', 'ready'].includes(item.status) && (
                          <button type="button" onClick={() => download(`/imports/${item.id}/report.csv`, `audience-import-${item.id}.csv`, toast)} className={cn('inline-flex cursor-pointer items-center gap-1 text-[0.8125rem] font-semibold text-accent-ink hover:underline', focusRing)}>
                            <DownloadIcon size={15} /> Report
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
            </tbody>
          </table>
        </div>
      )}
      {list.data && list.data.pagination.total > 20 && (
        <div className="px-5">
          <Pagination page={page} limit={20} total={list.data.pagination.total} totalPages={list.data.pagination.totalPages} onPageChange={(next) => update({ page: next > 1 ? String(next) : null })} itemLabel="imports" />
        </div>
      )}
    </Card>
  )
}
