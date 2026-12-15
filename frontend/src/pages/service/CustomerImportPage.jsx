import { useQueryClient } from '@tanstack/react-query'
import { useMemo, useRef, useState } from 'react'
import { Link } from 'react-router'
import { queryKeys } from '../../api/keys'
import { importCustomerChunk, useCustomerImports, useProducts } from '../../api/service'
import { PageHeader } from '../../components/PageHeader'
import { CheckCircleIcon, ChevronLeftIcon, DownloadIcon, UploadIcon } from '../../components/icons'
import { Alert } from '../../components/ui/Alert'
import { Button } from '../../components/ui/Button'
import { buttonStyles } from '../../components/ui/button-styles'
import { Card } from '../../components/ui/Card'
import { SearchSelect } from '../../components/ui/SearchSelect'
import { Select } from '../../components/ui/Select'
import { saveFile } from '../../lib/api'
import { cn } from '../../lib/cn'
import { formatDateTime } from '../../lib/format'
import { focusRing } from '../../lib/styles'
import { readSpreadsheet } from '../../lib/spreadsheet'
import { ColumnMapper } from './ColumnMapper'
import { CUSTOMER_FIELDS, csvOf, findHeaderRow, guessMapping, rowsFrom } from './columnMapping'
import { termLabel, useServiceLookups } from './serviceFormat'

const MAX_ROWS = 20_000
const CHUNK = 250
const EMPTY_TOTALS = { customersCreated: 0, customersMatched: 0, warrantiesCreated: 0, warrantiesExisting: 0, errors: 0 }

function addTotals(a, b) {
  return Object.fromEntries(Object.keys(EMPTY_TOTALS).map((key) => [key, (a[key] ?? 0) + (b[key] ?? 0)]))
}

function Step({ number, title, active, done, children }) {
  return (
    <Card className={cn('gap-4 px-5 py-5', !active && !done && 'opacity-60')}>
      <h2 className="flex items-center gap-3 text-[1rem] font-bold">
        <span className={cn('flex size-7 flex-none items-center justify-center rounded-full text-[0.8125rem]', done ? 'bg-mint text-mint-ink' : active ? 'bg-accent text-white' : 'bg-line-soft text-muted')}>
          {done ? <CheckCircleIcon size={16} /> : number}
        </span>
        {title}
      </h2>
      {(active || done) && children}
    </Card>
  )
}

function Tile({ label, value, tone = 'plain' }) {
  const tones = { plain: 'bg-page', mint: 'bg-mint/60 text-mint-ink', sun: 'bg-sun/60 text-sun-ink', rose: 'bg-rose/60 text-rose-ink' }
  return (
    <div className={cn('flex flex-col gap-0.5 rounded-control px-4 py-3', tones[tone])}>
      <span className="text-[1.375rem] font-bold tabular-nums">{value.toLocaleString('en-IN')}</span>
      <span className="text-[0.78125rem]">{label}</span>
    </div>
  )
}

/**
 * Import customers (and what they bought) from Excel or CSV. The person matches the file's
 * columns to ours, the whole file is checked (nothing saved), unknown products are mapped to the
 * catalog, then the good rows are imported in chunks. An import that stops can carry on.
 */
export function CustomerImportPage() {
  const lookups = useServiceLookups()
  const queryClient = useQueryClient()
  const imports = useCustomerImports()
  const products = useProducts({ active: 'true', limit: 500 })
  const [file, setFile] = useState(null) // { name, sheets }
  const [sheetIndex, setSheetIndex] = useState(0)
  const [mapping, setMapping] = useState({})
  const [defaultBrand, setDefaultBrand] = useState('')
  const [check, setCheck] = useState(null) // { totals, results }
  const [aliases, setAliases] = useState({}) // "brand|name" -> productId
  const [progress, setProgress] = useState(null) // { done, total, label }
  const [result, setResult] = useState(null)
  const [problem, setProblem] = useState(null)
  const stopRef = useRef(false)

  const sheet = file?.sheets[sheetIndex]
  const headerIndex = sheet ? findHeaderRow(sheet.rows, CUSTOMER_FIELDS) : 0
  const header = sheet?.rows[headerIndex] ?? []
  const rows = useMemo(() => (sheet ? rowsFrom(sheet.rows, headerIndex, mapping) : []), [sheet, headerIndex, mapping])
  const missing = CUSTOMER_FIELDS.filter((field) => field.required && mapping[field.key] === undefined)
  const unfinished = (imports.data ?? []).find((batch) => !batch.finishedAt && file && batch.fileName === file.name && batch.totalRows === rows.length)

  const unknownProducts = useMemo(() => {
    const seen = new Map()
    for (const item of check?.results ?? []) {
      if (!item.unknownProduct) continue
      const key = `${item.unknownProduct.brand}|${item.unknownProduct.name}`
      seen.set(key, { ...item.unknownProduct, key, rows: (seen.get(key)?.rows ?? 0) + 1 })
    }
    return [...seen.values()].sort((a, b) => b.rows - a.rows)
  }, [check])
  const productAliases = Object.entries(aliases)
    .filter(([, productId]) => productId)
    .map(([key, productId]) => {
      const [brand, ...name] = key.split('|')
      return { brand, name: name.join('|'), productId }
    })

  const pick = async (event) => {
    const chosen = event.target.files?.[0]
    event.target.value = ''
    if (!chosen) return
    setProblem(null)
    setCheck(null)
    setResult(null)
    try {
      const read = await readSpreadsheet(chosen, { maxRows: MAX_ROWS + 20 })
      const usable = read.sheets.findIndex((item) => item.rows.length > 1)
      if (usable === -1) throw new Error('The file has no rows to import.')
      setFile(read)
      setSheetIndex(usable)
      const first = read.sheets[usable]
      setMapping(guessMapping(first.rows[findHeaderRow(first.rows, CUSTOMER_FIELDS)] ?? [], CUSTOMER_FIELDS))
    } catch (error) {
      setProblem(error.message)
    }
  }

  /** Sends the rows in chunks; returns the summed totals and every row's result. */
  const send = async (list, { apply, batchId: startBatch = null }) => {
    let totals = EMPTY_TOTALS
    const results = []
    let batchId = startBatch
    stopRef.current = false
    for (let start = 0; start < list.length; start += CHUNK) {
      if (stopRef.current) break
      const chunk = list.slice(start, start + CHUNK)
      setProgress({ done: start, total: list.length, label: apply ? 'Importing' : 'Checking' })
      const response = await importCustomerChunk({
        rows: chunk,
        startRow: chunk[0].rowNumber,
        apply,
        batchId: batchId ?? undefined,
        fileName: file.name,
        totalRows: rows.length,
        finished: apply && start + CHUNK >= list.length,
        defaultBrand: defaultBrand || null,
        productAliases,
      })
      batchId = response.batchId ?? batchId
      totals = addTotals(totals, response.totals)
      results.push(...response.results)
    }
    setProgress(null)
    return { totals, results, batchId, stopped: stopRef.current }
  }

  const runCheck = async () => {
    setProblem(null)
    if (rows.length === 0) return setProblem('No rows to import under the column names.')
    if (rows.length > MAX_ROWS) return setProblem(`Import up to ${MAX_ROWS.toLocaleString('en-IN')} rows at a time. Split the file.`)
    try {
      setCheck(await send(rows, { apply: false }))
    } catch (error) {
      setProgress(null)
      setProblem(error.message)
    }
  }

  const runImport = async ({ resume = false } = {}) => {
    setProblem(null)
    const from = resume && unfinished ? unfinished.nextRow : 0
    const list = rows.filter((row) => row.rowNumber >= from)
    try {
      const done = await send(list, { apply: true, batchId: resume ? unfinished.id : null })
      setResult(done)
    } catch (error) {
      setProgress(null)
      setProblem(`${error.message} The rows sent so far are saved: choose the same file again to carry on.`)
    } finally {
      queryClient.invalidateQueries({ queryKey: queryKeys.service })
    }
  }

  const downloadErrors = (source) => {
    const errors = source.results.filter((item) => item.outcome === 'error')
    const byRow = new Map(rows.map((row) => [row.rowNumber, row]))
    const fields = CUSTOMER_FIELDS.filter((field) => mapping[field.key] !== undefined)
    const csv = csvOf(
      ['Row', 'Problem', ...fields.map((field) => field.label)],
      errors.map((item) => [item.row, item.errors.join('; '), ...fields.map((field) => byRow.get(item.row)?.[field.key] ?? '')]),
    )
    saveFile(new Blob([csv], { type: 'text/csv' }), `${file.name.replace(/\.\w+$/, '')}-problems.csv`)
  }

  const productOptions = (brand) =>
    (products.data?.products ?? [])
      .filter((product) => product.brand === brand && product.warrantyMonths)
      .map((product) => ({ value: product.id, label: product.size ? `${product.name} · ${product.size}` : product.name, hint: termLabel(product.warrantyMonths), keywords: product.code }))

  const checkErrors = check?.results.filter((item) => item.outcome === 'error') ?? []
  const stage = result ? 4 : check ? 3 : file ? 2 : 1

  return (
    <div className="flex max-w-4xl flex-col gap-5">
      <div className="flex flex-col gap-2">
        <Link to="/customers" className={cn('flex w-fit items-center gap-1 text-[0.8125rem] font-semibold text-muted hover:text-ink', focusRing)}>
          <ChevronLeftIcon size={16} /> Customers
        </Link>
        <PageHeader title="Import customers" eyebrow="From Excel (.xlsx) or CSV. Nothing is saved until the last step." />
      </div>
      {problem && <Alert>{problem}</Alert>}

      <Step number={1} title="Choose the file" active={stage === 1} done={stage > 1}>
        <label className="flex h-14 cursor-pointer items-center justify-center gap-2 rounded-control border border-dashed border-field-line bg-field text-[0.9375rem] font-semibold text-ink-2 hover:border-focus hover:text-accent-ink">
          <UploadIcon size={18} /> {file ? `${file.name} · choose another file` : 'Choose a file'}
          <input type="file" accept=".xlsx,.csv,text/csv" onChange={pick} className="hidden" disabled={Boolean(progress)} />
        </label>
        {file && file.sheets.length > 1 && (
          <label className="flex flex-col gap-1.5 text-[0.8125rem] font-semibold">
            Sheet
            <Select value={sheetIndex} onChange={(event) => { const index = Number(event.target.value); setSheetIndex(index); setCheck(null); const rowsOf = file.sheets[index].rows; setMapping(guessMapping(rowsOf[findHeaderRow(rowsOf, CUSTOMER_FIELDS)] ?? [], CUSTOMER_FIELDS)) }} wrapperClassName="w-64">
              {file.sheets.map((item, index) => <option key={item.name} value={index}>{item.name} ({item.rows.length} rows)</option>)}
            </Select>
          </label>
        )}
        {!file && (imports.data?.length ?? 0) > 0 && (
          <div className="flex flex-col gap-1.5 text-[0.8125rem] text-ink-2">
            <span className="font-semibold text-ink">Recent imports</span>
            {imports.data.slice(0, 3).map((batch) => (
              <span key={batch.id}>
                {batch.fileName || 'File'} · {formatDateTime(batch.createdAt)} · {batch.totals.customersCreated} new, {batch.totals.warrantiesCreated} warranties
                {!batch.finishedAt && <strong className="text-sun-ink"> · stopped at row {batch.nextRow} (choose the same file to carry on)</strong>}
              </span>
            ))}
          </div>
        )}
      </Step>

      <Step number={2} title="Match the columns" active={stage === 2} done={stage > 2}>
        {stage === 2 ? (
          <>
            <p className="text-[0.84375rem] text-ink-2">
              {rows.length.toLocaleString('en-IN')} rows found, column names on row {headerIndex + 1}. Pick which column holds what. Name and phone are needed; add product, purchase date and serial to register warranties too.
            </p>
            <ColumnMapper fields={CUSTOMER_FIELDS} header={header} sample={sheet.rows[headerIndex + 1]} mapping={mapping} onChange={(next) => { setMapping(next); setCheck(null) }} />
            <label className="flex flex-col gap-1.5 text-[0.8125rem] font-semibold">
              Brand for rows without one
              <Select value={defaultBrand} onChange={(event) => setDefaultBrand(event.target.value)} wrapperClassName="w-64">
                <option value="">None (those rows need a brand column)</option>
                {(lookups.config?.brands ?? []).map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
              </Select>
            </label>
            <div className="flex flex-wrap items-center gap-3">
              <Button onClick={runCheck} loading={Boolean(progress)} disabled={missing.length > 0 || rows.length === 0}>Check {rows.length.toLocaleString('en-IN')} rows</Button>
              {missing.length > 0 && <span className="text-[0.8125rem] text-rose-ink">Pick the {missing.map((field) => field.label.toLowerCase()).join(' and ')} column.</span>}
            </div>
          </>
        ) : (
          <p className="text-[0.84375rem] text-ink-2">
            {rows.length.toLocaleString('en-IN')} rows · {Object.keys(mapping).length} columns used ·{' '}
            {!result && <button type="button" onClick={() => setCheck(null)} className="cursor-pointer font-semibold text-accent-ink hover:underline">Change</button>}
          </p>
        )}
      </Step>

      <Step number={3} title="Check, then import" active={stage === 3} done={stage > 3}>
        {check && (
          <>
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-5">
              <Tile label="New customers" value={check.totals.customersCreated} tone="mint" />
              <Tile label="Already customers" value={check.totals.customersMatched} />
              <Tile label="Warranties to add" value={check.totals.warrantiesCreated} tone="mint" />
              <Tile label="Already registered" value={check.totals.warrantiesExisting} />
              <Tile label="Rows with problems" value={check.totals.errors} tone={check.totals.errors ? 'rose' : 'plain'} />
            </div>

            {unknownProducts.length > 0 && (
              <div className="flex flex-col gap-3 rounded-control border border-line p-4">
                <p className="text-[0.875rem] font-semibold">Products not in the catalog</p>
                <p className="-mt-2 text-[0.8125rem] text-muted">Pick the catalog product each name means. It’s remembered for next time. Rows you leave are skipped.</p>
                <ul className="flex flex-col gap-2.5">
                  {unknownProducts.slice(0, 50).map((item) => (
                    <li key={item.key} className="grid items-center gap-2 sm:grid-cols-[1fr_18rem]">
                      <span className="min-w-0 text-[0.84375rem]">
                        <strong className="break-words">{item.name}</strong>
                        <span className="text-muted"> · {lookups.brand(item.brand)} · {item.rows} row{item.rows === 1 ? '' : 's'}</span>
                      </span>
                      <SearchSelect label={`Catalog product for ${item.name}`} value={aliases[item.key] ?? ''} onChange={(productId) => setAliases((current) => ({ ...current, [item.key]: productId }))} options={productOptions(item.brand)} emptyLabel="Skip these rows" searchPlaceholder="Find a product" searchFrom={1} className="h-11 text-[0.84375rem]" />
                    </li>
                  ))}
                </ul>
                {productAliases.length > 0 && <Button variant="secondary" size="sm" className="w-fit" onClick={runCheck} loading={Boolean(progress)}>Check again with these products</Button>}
                {(products.data?.products.length ?? 0) === 0 && (
                  <Alert tone="info">The catalog is empty. <Link to="/products" className="font-semibold underline">Add products</Link> first, or add a “warranty” column (months or years) to the file.</Alert>
                )}
              </div>
            )}

            {checkErrors.length > 0 && (
              <div className="flex flex-col gap-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-[0.875rem] font-semibold">Rows with problems (skipped)</p>
                  <Button variant="secondary" size="sm" onClick={() => downloadErrors(check)}><DownloadIcon size={15} /> Download them</Button>
                </div>
                <ul className="flex max-h-60 flex-col gap-1 overflow-auto rounded-control bg-page px-4 py-3 text-[0.8125rem] scrollbar-thin">
                  {checkErrors.slice(0, 200).map((item) => <li key={item.row}><strong>Row {item.row}:</strong> {item.errors.join(', ')}</li>)}
                </ul>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-3 border-t border-line-soft pt-4">
              {unfinished ? (
                <>
                  <Button onClick={() => runImport({ resume: true })} loading={Boolean(progress)}>Carry on from row {unfinished.nextRow}</Button>
                  <Button variant="secondary" onClick={() => runImport()} disabled={Boolean(progress)}>Start again from the top</Button>
                </>
              ) : (
                <Button onClick={() => runImport()} loading={Boolean(progress)} disabled={check.totals.customersCreated + check.totals.customersMatched === 0}>
                  Import {(check.totals.customersCreated + check.totals.customersMatched).toLocaleString('en-IN')} rows
                </Button>
              )}
              <span className="text-[0.8125rem] text-muted">Known customers aren’t changed, only their empty details filled in. Importing the same file twice adds nothing.</span>
            </div>
          </>
        )}
      </Step>

      {progress && (
        <Card className="sticky bottom-4 gap-2 px-5 py-4 shadow-card">
          <div className="flex items-center justify-between text-[0.84375rem] font-semibold">
            <span>{progress.label}… {Math.min(progress.done + CHUNK, progress.total).toLocaleString('en-IN')} of {progress.total.toLocaleString('en-IN')}</span>
            <button type="button" onClick={() => { stopRef.current = true }} className="cursor-pointer text-[0.8125rem] text-accent-ink hover:underline">Stop</button>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-line-soft">
            <div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${(progress.done / Math.max(1, progress.total)) * 100}%` }} />
          </div>
        </Card>
      )}

      {result && (
        <Card className="gap-4 px-5 py-5">
          <Alert tone={result.stopped ? 'warning' : 'success'}>
            {result.stopped ? 'Stopped. The rows sent so far are saved; choose the same file to carry on.' : 'Import finished.'}{' '}
            {result.totals.customersCreated} new customers, {result.totals.customersMatched} already known, {result.totals.warrantiesCreated} warranties added
            {result.totals.errors > 0 && `, ${result.totals.errors} rows skipped`}.
          </Alert>
          <div className="flex flex-wrap gap-2">
            <Link to="/customers" className={buttonStyles()}>See customers</Link>
            {result.totals.errors > 0 && <Button variant="secondary" onClick={() => downloadErrors(result)}><DownloadIcon size={16} /> Download skipped rows</Button>}
            <Button variant="ghost" onClick={() => { setFile(null); setCheck(null); setResult(null); setAliases({}) }}>Import another file</Button>
          </div>
        </Card>
      )}
    </div>
  )
}
