import { useRef, useState } from 'react'
import { isWorking, uploadHistoryFile, useHistoryImports } from '../../../api/chatHistory'
import { AlertIcon, InboxIcon, UploadIcon } from '../../../components/icons'
import { useQueryClient } from '@tanstack/react-query'
import { queryKeys } from '../../../api/keys'
import { Alert } from '../../../components/ui/Alert'
import { Button } from '../../../components/ui/Button'
import { Card, CardHeader } from '../../../components/ui/Card'
import { EmptyState } from '../../../components/ui/EmptyState'
import { FormField } from '../../../components/ui/FormField'
import { Pagination } from '../../../components/ui/Pagination'
import { Pill } from '../../../components/ui/Pill'
import { Select } from '../../../components/ui/Select'
import { Skeleton } from '../../../components/ui/Skeleton'
import { cn } from '../../../lib/cn'
import { formatDate, formatDateTime } from '../../../lib/format'
import { focusRing } from '../../../lib/styles'
import { cellClass, headClass } from '../audience/audienceFormat'
import { DATE_ORDERS, IMPORT_STATUS, number, TIMEZONES } from './historyFormat'
import { ProgressBar } from './ProgressBar'

const PAGE_SIZE = 20
const MB = 1024 * 1024

/** Brand → files → upload. Each file becomes one import, and its dry run starts by itself. */
function UploadCard({ brands, maxBytes }) {
  const queryClient = useQueryClient()
  const input = useRef(null)
  const [brand, setBrand] = useState('')
  const [timezone, setTimezone] = useState('Asia/Kolkata')
  const [dateOrder, setDateOrder] = useState('auto')
  const [files, setFiles] = useState([]) // { file, state: 'waiting'|'uploading'|'done'|'failed', part, error }
  const [uploading, setUploading] = useState(false)
  const brandName = brands.find((item) => item.key === brand)?.label
  const waiting = files.filter((item) => item.state === 'waiting' || item.state === 'failed')

  function pick(event) {
    const chosen = [...(event.target.files ?? [])]
    event.target.value = ''
    setFiles(
      chosen.map((file) => {
        const error = !/\.csv$/i.test(file.name)
          ? 'Not a CSV file'
          : file.size === 0
            ? 'The file is empty'
            : maxBytes && file.size > maxBytes
              ? `Over ${Math.round(maxBytes / MB)} MB. Split it into smaller files.`
              : null
        return { file, state: error ? 'refused' : 'waiting', part: 0, error }
      }),
    )
  }

  async function upload() {
    setUploading(true)
    const change = (file, changes) =>
      setFiles((list) => list.map((item) => (item.file === file ? { ...item, ...changes } : item)))
    for (const { file } of waiting) {
      change(file, { state: 'uploading', part: 0, error: null })
      try {
        await uploadHistoryFile(file, { brand, timezone, dateOrder }, (part) => change(file, { part }))
        change(file, { state: 'done', part: 1 })
      } catch (error) {
        change(file, { state: 'failed', error: error.message })
      }
      queryClient.invalidateQueries({ queryKey: queryKeys.chatHistory })
    }
    setUploading(false)
  }

  return (
    <Card className="gap-5">
      <CardHeader
        title="Import chat history"
        subtitle="Pick the brand and its CSV files from ConvertWay. Every file gets a dry run first: nothing goes into the chats until you press Import."
      />
      <div className="grid gap-4 md:grid-cols-3">
        <FormField id="wh-brand" label="Brand" hint="All the files you pick must be this brand’s">
          <Select id="wh-brand" value={brand} disabled={uploading} onChange={(event) => setBrand(event.target.value)}>
            <option value="">Pick a brand</option>
            {brands.map((item) => (
              <option key={item.key} value={item.key}>{item.label}</option>
            ))}
          </Select>
        </FormField>
        <FormField id="wh-zone" label="Times in the file are in">
          <Select id="wh-zone" value={timezone} disabled={uploading} onChange={(event) => setTimezone(event.target.value)}>
            {TIMEZONES.map((item) => (
              <option key={item.key} value={item.key}>{item.label}</option>
            ))}
          </Select>
        </FormField>
        <FormField id="wh-order" label="Dates are written">
          <Select id="wh-order" value={dateOrder} disabled={uploading} onChange={(event) => setDateOrder(event.target.value)}>
            {DATE_ORDERS.map((item) => (
              <option key={item.key} value={item.key}>{item.label}</option>
            ))}
          </Select>
        </FormField>
      </div>

      {files.length > 0 && (
        <ul className="flex flex-col divide-y divide-line-soft rounded-control border border-line-soft">
          {files.map(({ file, state, part, error }) => (
            <li key={`${file.name}-${file.size}-${file.lastModified}`} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 text-[0.84375rem]">
              <span className="min-w-0 flex-1 truncate font-semibold" title={file.name}>{file.name}</span>
              <span className="text-muted tabular-nums">{(file.size / MB).toFixed(1)} MB</span>
              {state === 'uploading' && <ProgressBar value={part} label={`Uploading ${file.name}`} className="w-40" />}
              {state === 'done' && <Pill size="sm" tone="mint">Uploaded</Pill>}
              {error && (
                <span className="flex items-center gap-1.5 text-rose-ink"><AlertIcon size={15} /> {error}</span>
              )}
            </li>
          ))}
        </ul>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <input ref={input} type="file" multiple accept=".csv,text/csv" className="sr-only" onChange={pick} aria-label="Choose CSV files" tabIndex={-1} />
        <Button variant="secondary" onClick={() => input.current?.click()} disabled={uploading}>
          Choose CSV files
        </Button>
        <Button onClick={upload} loading={uploading} disabled={!brand || waiting.length === 0}>
          {!uploading && <UploadIcon size={17} />}
          {uploading ? 'Uploading. Keep this page open' : waiting.length > 0 && brandName ? `Upload ${waiting.length} for ${brandName} and check` : 'Upload and check'}
        </Button>
      </div>
    </Card>
  )
}

/** How full the database is: a full one stops the whole CRM, so imports stop before. */
function StorageNote({ storage }) {
  const left = Math.max(0, storage.limitMb - storage.usedMb)
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap justify-between gap-x-4 gap-y-1 text-[0.8125rem]">
        <span className="font-semibold text-ink-2">CRM database</span>
        <span className="text-muted tabular-nums">
          {number(Math.round(storage.usedMb))} MB used. Imports stop at {number(storage.limitMb)} MB ({number(Math.round(left))} MB left)
        </span>
      </div>
      <ProgressBar value={storage.usedMb / storage.limitMb} label="Database space used" tone={left < 50 ? 'rose' : 'accent'} />
    </div>
  )
}

export function HistoryImports({ brands, params, update }) {
  const filters = { page: Number(params.get('page')) || 1, limit: PAGE_SIZE, brand: params.get('brand') ?? '' }
  const list = useHistoryImports(filters)
  const data = list.data
  const label = (key) => brands.find((item) => item.key === key)?.label ?? key

  return (
    <div className="flex flex-col gap-6">
      <UploadCard brands={brands} maxBytes={data?.limits.fileBytes} />

      <Card className="gap-5">
        <CardHeader
          title="Files"
          subtitle="Open a file to see its dry run, import it, or roll it back."
          action={
            <Select variant="filter" aria-label="Brand" value={filters.brand} onChange={(event) => update({ brand: event.target.value })}>
              <option value="">All brands</option>
              {brands.map((item) => (
                <option key={item.key} value={item.key}>{item.label}</option>
              ))}
            </Select>
          }
        />
        {data && <StorageNote storage={data.storage} />}
        {data && (
          <dl className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 xl:grid-cols-5">
            {data.brands.map((item) => (
              <div key={item.key} className="flex flex-col rounded-xl border border-line-soft bg-page/60 px-3.5 py-2.5">
                <dt className="text-[0.75rem] font-semibold text-muted">{item.label}</dt>
                <dd className="text-xl font-bold tabular-nums">{number(item.messages)}</dd>
                <dd className="text-[0.75rem] text-muted">messages from {number(item.chats)} people</dd>
              </div>
            ))}
          </dl>
        )}
        {list.isError && <Alert>{list.error.message}</Alert>}
        {list.isPending && <Skeleton className="h-40 w-full rounded-control" />}
        {data?.imports.length === 0 && (
          <EmptyState icon={InboxIcon} title="No files yet" description="Files you upload show here with their dry run." className="py-10" />
        )}
        {data?.imports.length > 0 && (
          <div className="-mx-6.5 overflow-x-auto">
            <table className="w-full min-w-[46rem] border-separate border-spacing-0 text-left text-[0.84375rem]">
              <thead>
                <tr>
                  <th scope="col" className={cn(headClass, 'pl-6.5')}>File</th>
                  <th scope="col" className={headClass}>Brand</th>
                  <th scope="col" className={headClass}>Messages from</th>
                  <th scope="col" className={cn(headClass, 'text-right')}>Messages</th>
                  <th scope="col" className={cn(headClass, 'pr-6.5')}>Status</th>
                </tr>
              </thead>
              <tbody>
                {data.imports.map((item) => {
                  const counts = item.result ?? item.check
                  const done = item.progress.total ? item.progress.done / item.progress.total : 0
                  return (
                    <tr key={item.id} className="hover:bg-page/60">
                      <td className={cn(cellClass, 'max-w-80 pl-6.5')}>
                        <button
                          type="button"
                          onClick={() => update({ import: item.id })}
                          className={cn('block max-w-full cursor-pointer truncate rounded text-left font-semibold text-accent-ink hover:underline', focusRing)}
                          title={item.fileName}
                        >
                          {item.fileName}
                        </button>
                        <span className="text-[0.75rem] text-muted">
                          {item.createdBy?.name ?? 'Someone'}, {formatDateTime(item.createdAt)}
                        </span>
                      </td>
                      <td className={cn(cellClass, 'whitespace-nowrap')}>{label(item.brand)}</td>
                      <td className={cn(cellClass, 'whitespace-nowrap')}>
                        {counts?.from ? `${formatDate(counts.from)} – ${formatDate(counts.to)}` : '—'}
                      </td>
                      <td className={cn(cellClass, 'text-right tabular-nums')}>{counts ? number(counts.imported) : '—'}</td>
                      <td className={cn(cellClass, 'pr-6.5')}>
                        <Pill size="sm" tone={IMPORT_STATUS[item.status].tone}>
                          {IMPORT_STATUS[item.status].label}
                          {isWorking(item) && item.status !== 'rolling_back' && ` ${Math.round(done * 100)}%`}
                        </Pill>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
        {data && (
          <Pagination {...data.pagination} onPageChange={(page) => update({ page: String(page) })} itemLabel="files" />
        )}
      </Card>
    </div>
  )
}
