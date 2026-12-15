import { useState } from 'react'
import { useImportProducts } from '../../api/service'
import { UploadIcon } from '../../components/icons'
import { useToast } from '../../components/toast/useToast'
import { Alert } from '../../components/ui/Alert'
import { Button } from '../../components/ui/Button'
import { Dialog } from '../../components/ui/Dialog'
import { readSpreadsheet } from '../../lib/spreadsheet'
import { ColumnMapper } from './ColumnMapper'
import { PRODUCT_FIELDS, findHeaderRow, guessMapping, rowsFrom } from './columnMapping'

const MAX_ROWS = 2000

/** Import the product catalog from Excel or CSV: brand, name, warranty… Checks first, then saves. */
export function ImportProductsDialog({ open, onClose }) {
  const importProducts = useImportProducts()
  const toast = useToast()
  const [sheet, setSheet] = useState(null) // { fileName, rows, headerIndex }
  const [mapping, setMapping] = useState({})
  const [check, setCheck] = useState(null)
  const [problem, setProblem] = useState(null)
  const busy = importProducts.isPending

  const pick = async (event) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setProblem(null)
    setCheck(null)
    try {
      const read = await readSpreadsheet(file, { maxRows: MAX_ROWS + 10 })
      const rows = read.sheets.find((item) => item.rows.length > 1)?.rows ?? []
      if (rows.length < 2) throw new Error('The file has no product rows.')
      const headerIndex = findHeaderRow(rows, PRODUCT_FIELDS)
      setSheet({ fileName: file.name, rows, headerIndex })
      setMapping(guessMapping(rows[headerIndex], PRODUCT_FIELDS))
    } catch (error) {
      setProblem(error.message)
    }
  }

  const missing = PRODUCT_FIELDS.filter((field) => field.required && mapping[field.key] === undefined)
  const run = (apply) => {
    const rows = rowsFrom(sheet.rows, sheet.headerIndex, mapping)
    if (rows.length > MAX_ROWS) return setProblem(`Import up to ${MAX_ROWS} products at a time.`)
    setProblem(null)
    importProducts.mutate(
      { rows, apply },
      {
        onSuccess: (result) => {
          if (!apply) return setCheck(result)
          toast.success('Products imported', `${result.totals.created} added, ${result.totals.updated} updated`)
          onClose()
        },
        onError: (error) => setProblem(error.message),
      },
    )
  }
  const errors = check?.results.filter((result) => result.outcome === 'error') ?? []

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Import products"
      description="Each row: brand, product name and warranty (e.g. “5 years” or “60”). Rows with the same brand and code (or name and size) update the product."
      size="lg"
      busy={busy}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          {sheet && !check && <Button onClick={() => run(false)} loading={busy} disabled={missing.length > 0}>Check the file</Button>}
          {check && <Button onClick={() => run(true)} loading={busy} disabled={check.totals.created + check.totals.updated === 0}>Import {check.totals.created + check.totals.updated} products</Button>}
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {problem && <Alert>{problem}</Alert>}
        <label className="flex h-12 cursor-pointer items-center justify-center gap-2 rounded-control border border-dashed border-field-line bg-field text-[0.875rem] font-semibold text-ink-2 hover:border-focus hover:text-accent-ink">
          <UploadIcon size={17} /> {sheet ? `${sheet.fileName} · choose another file` : 'Choose an Excel (.xlsx) or CSV file'}
          <input type="file" accept=".xlsx,.csv,text/csv" onChange={pick} className="hidden" />
        </label>
        {sheet && !check && (
          <ColumnMapper fields={PRODUCT_FIELDS} header={sheet.rows[sheet.headerIndex]} sample={sheet.rows[sheet.headerIndex + 1]} mapping={mapping} onChange={setMapping} />
        )}
        {check && (
          <>
            <Alert tone={errors.length ? 'warning' : 'success'}>
              {check.totals.created} new, {check.totals.updated} to update
              {errors.length > 0 && `, ${errors.length} rows with problems (they will be skipped)`}.
            </Alert>
            {errors.length > 0 && (
              <ul className="flex max-h-56 flex-col gap-1 overflow-auto text-[0.8125rem] scrollbar-thin">
                {errors.slice(0, 100).map((error) => (
                  <li key={error.row}><strong>Row {error.row}:</strong> {error.errors.join(', ')}</li>
                ))}
              </ul>
            )}
            <button type="button" onClick={() => setCheck(null)} className="w-fit cursor-pointer text-[0.8125rem] font-semibold text-accent-ink hover:underline">Change the columns</button>
          </>
        )}
      </div>
    </Dialog>
  )
}
