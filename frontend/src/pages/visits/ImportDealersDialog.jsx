import { useState } from 'react'
import { useImportDealers } from '../../api/visits'
import { DownloadIcon, UploadIcon } from '../../components/icons'
import { useToast } from '../../components/toast/useToast'
import { Alert } from '../../components/ui/Alert'
import { Button } from '../../components/ui/Button'
import { Dialog } from '../../components/ui/Dialog'
import { saveFile } from '../../lib/api'

const MAX_ROWS = 2000
const CHUNK = 250 // keeps each request well under the server's upload limit

/** Spreadsheet column names people use -> our field names. */
const HEADERS = {
  code: ['code', 'dealer code', 'shop code', 'id'],
  name: ['name', 'shop name', 'dealer name', 'shop', 'dealer', 'firm', 'firm name', 'business name'],
  type: ['type', 'dealer type', 'partner type'],
  status: ['status'],
  brands: ['brands', 'brand'],
  contactName: ['contact', 'contact name', 'owner', 'owner name', 'contact person'],
  phone: ['phone', 'mobile', 'phone number', 'mobile number', 'contact number'],
  email: ['email', 'email id', 'e-mail'],
  gstin: ['gstin', 'gst', 'gst number', 'gst no'],
  address: ['address', 'full address'],
  area: ['area', 'locality', 'location area'],
  city: ['city', 'town'],
  state: ['state'],
  pincode: ['pincode', 'pin', 'pin code', 'postal code'],
  lat: ['lat', 'latitude'],
  lng: ['lng', 'long', 'lon', 'longitude'],
  location: ['location', 'map', 'map link', 'google maps', 'google map link', 'coordinates'],
  executive: ['executive', 'sales executive', 'executive email', 'field executive', 'assigned to', 'exec'],
}
const TEMPLATE = 'code,name,type,status,brands,contact,phone,email,gstin,address,area,city,state,pincode,location,executive\n,Sharma Furniture,Partner,Active,springfit,Ramesh Sharma,9876543210,,,"12 Main Market",Lajpat Nagar,Delhi,Delhi,110024,"28.5677, 77.2433",ravi@company.in\n'

/** Splits CSV text into rows of cells (handles quotes, commas and new lines inside quotes). */
function parseCsv(text) {
  const rows = []
  let row = []
  let cell = ''
  let quoted = false
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') {
        cell += '"'
        index += 1
      } else if (char === '"') quoted = false
      else cell += char
    } else if (char === '"') quoted = true
    else if (char === ',') {
      row.push(cell)
      cell = ''
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[index + 1] === '\n') index += 1
      row.push(cell)
      rows.push(row)
      row = []
      cell = ''
    } else cell += char
  }
  if (cell || row.length) {
    row.push(cell)
    rows.push(row)
  }
  return rows.filter((cells) => cells.some((value) => value.trim()))
}

function toRows(text) {
  const [header = [], ...lines] = parseCsv(text.replace(/^﻿/, ''))
  const columns = header.map((name) => {
    const clean = name.trim().toLowerCase()
    return Object.entries(HEADERS).find(([, names]) => names.includes(clean))?.[0] ?? null
  })
  if (!columns.includes('name')) return { error: 'The first row must have the column names, with one called “name” (the shop name).' }
  const rows = lines.map((cells) =>
    Object.fromEntries(
      columns
        .map((key, index) => [key, (cells[index] ?? '').trim()])
        .filter(([key, value]) => key && value),
    ),
  )
  return { rows, columns: columns.filter(Boolean) }
}

/** Managers import dealers from a CSV (Excel: File → Save as → CSV). Checks first, then saves. */
export function ImportDealersDialog({ open, onClose }) {
  const importDealers = useImportDealers()
  const toast = useToast()
  const [file, setFile] = useState(null) // { name, rows }
  const [check, setCheck] = useState(null)
  const [problem, setProblem] = useState(null)
  const [busy, setBusy] = useState(false)

  const run = async (rows, apply) => {
    const total = { rows: 0, create: 0, update: 0, withLocation: 0, errors: [], applied: apply }
    for (let start = 0; start < rows.length; start += CHUNK) {
      const result = await importDealers.mutateAsync({ rows: rows.slice(start, start + CHUNK), apply })
      total.rows += result.rows
      total.create += result.create
      total.update += result.update
      total.withLocation += result.withLocation
      total.errors.push(...result.errors.map((error) => ({ ...error, row: error.row + start })))
      if (apply && !result.applied) break
    }
    return total
  }

  const pick = async (event) => {
    const chosen = event.target.files?.[0]
    event.target.value = ''
    if (!chosen) return
    setProblem(null)
    setCheck(null)
    const parsed = toRows(await chosen.text())
    if (parsed.error) return setProblem(parsed.error)
    if (parsed.rows.length === 0) return setProblem('The file has no dealer rows.')
    if (parsed.rows.length > MAX_ROWS) return setProblem(`Import up to ${MAX_ROWS} dealers at a time. Split the file.`)
    setFile({ name: chosen.name, rows: parsed.rows, columns: parsed.columns })
    setBusy(true)
    try {
      setCheck(await run(parsed.rows, false))
    } catch (error) {
      setProblem(error.message)
    } finally {
      setBusy(false)
    }
  }

  const apply = async () => {
    setBusy(true)
    try {
      const result = await run(file.rows, true)
      toast.success('Dealers imported', `${result.create} added, ${result.update} updated`)
      onClose()
    } catch (error) {
      setProblem(error.message)
    } finally {
      setBusy(false)
    }
  }

  const ready = check && check.errors.length === 0

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Import dealers"
      size="lg"
      busy={busy}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button onClick={apply} disabled={!ready} loading={busy && Boolean(check)}>
            {ready ? `Import ${check.rows} dealers` : 'Import'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <p className="text-[0.875rem] text-ink-2">
          Save your sheet as CSV (Excel: File → Save as → CSV) with a header row. Only <b>name</b> is required. A row whose
          <b> code</b> matches an existing dealer updates it. Executives are matched by email or name; locations can be a
          Google Maps link or “latitude, longitude”.
        </p>
        <div className="flex flex-wrap gap-2">
          <label className="inline-flex h-11 cursor-pointer items-center gap-2 rounded-control bg-accent px-5 text-sm font-semibold text-white shadow-accent hover:bg-accent-hover">
            <UploadIcon size={18} /> {file ? 'Choose another file' : 'Choose CSV file'}
            <input type="file" accept=".csv,text/csv" onChange={pick} className="sr-only" />
          </label>
          <Button variant="secondary" onClick={() => saveFile(new Blob([TEMPLATE], { type: 'text/csv' }), 'dealers-template.csv')}>
            <DownloadIcon size={18} /> Template
          </Button>
        </div>
        {file && (
          <p className="text-[0.8125rem] text-muted">
            {file.name}: {file.rows.length} rows · columns found: {file.columns.join(', ')}
          </p>
        )}
        {busy && !check && <p className="text-sm text-muted">Checking…</p>}
        {check && (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {[
              ['New', check.create],
              ['Updates', check.update],
              ['With location', check.withLocation],
              ['Problems', check.errors.length],
            ].map(([label, value]) => (
              <div key={label} className="rounded-xl bg-page px-3 py-2.5">
                <div className="text-lg font-bold tabular-nums">{value}</div>
                <div className="text-[0.75rem] text-muted">{label}</div>
              </div>
            ))}
          </div>
        )}
        {check?.errors.length > 0 && (
          <div className="flex flex-col gap-2">
            <Alert>Fix these rows in the file and choose it again. Nothing has been imported.</Alert>
            <ul className="max-h-56 overflow-y-auto rounded-xl border border-line text-[0.8125rem]">
              {check.errors.map((error) => (
                <li key={error.row} className="border-b border-line px-3 py-2 last:border-0">
                  <b>Row {error.row}</b>
                  {error.name ? ` (${error.name})` : ''}: {error.message}
                </li>
              ))}
            </ul>
          </div>
        )}
        {ready && <Alert tone="success">All {check.rows} rows look good.</Alert>}
        {problem && <Alert>{problem}</Alert>}
      </div>
    </Dialog>
  )
}
