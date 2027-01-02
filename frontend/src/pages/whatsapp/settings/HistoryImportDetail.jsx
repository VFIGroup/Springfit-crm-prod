import { useState } from 'react'
import { historyReport, isWorking, useHistoryAction, useHistoryImport } from '../../../api/chatHistory'
import { AlertIcon, ChevronLeftIcon, DownloadIcon } from '../../../components/icons'
import { useToast } from '../../../components/toast/useToast'
import { Alert } from '../../../components/ui/Alert'
import { Button } from '../../../components/ui/Button'
import { Card, CardHeader } from '../../../components/ui/Card'
import { Checkbox } from '../../../components/ui/Checkbox'
import { ConfirmDialog } from '../../../components/ui/ConfirmDialog'
import { FormField } from '../../../components/ui/FormField'
import { Pill } from '../../../components/ui/Pill'
import { Select } from '../../../components/ui/Select'
import { Skeleton } from '../../../components/ui/Skeleton'
import { saveFile } from '../../../lib/api'
import { cn } from '../../../lib/cn'
import { formatDate, formatDateTime } from '../../../lib/format'
import { cellClass, headClass } from '../audience/audienceFormat'
import { CATEGORY_LABEL, DATE_ORDERS, FILE_LABEL, IMPORT_STATUS, number, ROW_KIND, TIMEZONES } from './historyFormat'
import { HistoryReview } from './HistoryReview'
import { ProgressBar } from './ProgressBar'

const BLOCKING_WARNING = 'other_brand_file'
const WORKING_TEXT = {
  checking: 'Dry run: reading the file and comparing it with the CRM. Nothing is stored in the chats.',
  importing: 'Importing. You can leave this page; it goes on in the background.',
  rolling_back: 'Taking this file’s messages out again.',
}

function Stat({ label, value, hint, tone }) {
  return (
    <div className="flex flex-col rounded-xl border border-line-soft bg-page/60 px-3.5 py-2.5">
      <dt className="text-[0.75rem] font-semibold text-muted">{label}</dt>
      <dd className={cn('text-xl font-bold tabular-nums', tone === 'rose' && value > 0 && 'text-rose-ink')}>{number(value)}</dd>
      {hint && <dd className="text-[0.75rem] text-muted">{hint}</dd>}
    </div>
  )
}

function CountList({ title, entries }) {
  if (entries.length === 0) return null
  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-[0.84375rem] font-bold">{title}</h3>
      <dl className="flex flex-col gap-1 text-[0.84375rem]">
        {entries.map(([label, value]) => (
          <div key={label} className="flex justify-between gap-4">
            <dt className="text-ink-2">{label}</dt>
            <dd className="font-semibold tabular-nums">{number(value)}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

/** What the dry run found, or what the import did: the same numbers for both. */
function Results({ counts, imported }) {
  const people = counts.people
  const text = [
    ['Broken emojis and letters repaired', counts.repaired],
    ['Characters that were lost before the export', counts.broken],
    ['Formatting turned into WhatsApp’s', counts.html],
    ['With a photo or file link', counts.withFiles],
    ['Same message sent again (kept)', counts.repeated],
    ['Text over the length limit, cut', counts.cut],
  ].filter(([, value]) => value > 0)
  return (
    <div className="flex flex-col gap-5">
      <dl className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 xl:grid-cols-6">
        <Stat label="Rows in the file" value={counts.rows} />
        <Stat label={imported ? 'Imported' : 'Would be imported'} value={counts.imported} />
        <Stat label="From an earlier file" value={counts.duplicateFiles} hint="Left out" />
        <Stat label="Already in the CRM" value={counts.duplicateLive} hint="Left out" />
        <Stat label="Need your decision" value={counts.review} hint="Maybe already in the CRM" />
        <Stat label="Can’t be read" value={counts.invalid} hint="See the error report" tone="rose" />
      </dl>
      <div className="grid gap-6 md:grid-cols-2 xl:grid-cols-4">
        <CountList title="Kinds" entries={Object.entries(counts.categories).map(([key, value]) => [ROW_KIND[key] ?? key, value])} />
        <CountList title="Delivery status" entries={Object.entries(counts.statuses).sort((a, b) => b[1] - a[1]).map(([key, value]) => [key || 'None', value])} />
        {people && (
          <CountList
            title={`${number(people.total)} people`}
            entries={[
              ['With a lead of this brand', people.withLead],
              ['Customers without a lead', people.customerOnly],
              ['Not in the CRM', people.unknown],
            ]}
          />
        )}
        <CountList title="Text and files" entries={text} />
      </div>
      {people?.unknown > 0 && (
        <p className="text-[0.8125rem] text-muted">
          No leads are made for people who aren’t in the CRM. Their chats are under Imported chats, and show on their lead if they ever enquire.
        </p>
      )}
    </div>
  )
}

function expiryText({ signed, expired, meta, links, lastExpiry }) {
  if (meta > 0) return 'WhatsApp’s own links: they stop after minutes'
  if (signed === 0) return 'No end date in the link'
  if (expired === links) return 'All have stopped working'
  return `${expired > 0 ? `${number(expired)} have stopped working, the` : 'The'} last one stops ${formatDate(lastExpiry)}`
}

/** Where the file links point and whether they say when they stop. Only read, never opened. */
function Links({ links }) {
  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-[0.84375rem] font-bold">Photo and file links</h3>
      <p className="text-[0.8125rem] text-muted">The import keeps the links, not the files. Chats show the CRM’s own copies, which the developer saves separately. Without a copy, the chat says so.</p>
      <ul className="flex flex-col gap-1 text-[0.84375rem]">
        {links.map((item) => (
          <li key={item.host} className="flex flex-wrap justify-between gap-x-4">
            <span className="min-w-0 break-all">{item.host} ({number(item.links)})</span>
            <span className="text-muted">{expiryText(item)}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

function Preview({ sample }) {
  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-[0.84375rem] font-bold">Preview</h3>
      <p className="text-[0.8125rem] text-muted">A few messages of each kind, as they will show. Check the time, who wrote it and the text against ConvertWay.</p>
      <div className="-mx-6.5 max-h-112 overflow-auto">
        <table className="w-full min-w-[52rem] border-separate border-spacing-0 text-left text-[0.84375rem]">
          <thead>
            <tr>
              <th scope="col" className={cn(headClass, 'pl-6.5')}>Sent</th>
              <th scope="col" className={headClass}>Person</th>
              <th scope="col" className={headClass}>From</th>
              <th scope="col" className={cn(headClass, 'w-1/2')}>Message</th>
              <th scope="col" className={cn(headClass, 'pr-6.5')}>Status</th>
            </tr>
          </thead>
          <tbody>
            {sample.map((item, index) => (
              <tr key={index}>
                <td className={cn(cellClass, 'pl-6.5 align-top whitespace-nowrap')}>{formatDateTime(item.at)}</td>
                <td className={cn(cellClass, 'align-top whitespace-nowrap tabular-nums')}>{item.phone}</td>
                <td className={cn(cellClass, 'align-top')}>
                  {item.direction === 'in' ? 'Customer' : (item.by ?? 'Us')}
                  {CATEGORY_LABEL[item.category] && <span className="block text-[0.75rem] text-muted">{CATEGORY_LABEL[item.category]}</span>}
                </td>
                <td className={cn(cellClass, 'align-top')}>
                  <p className="line-clamp-4 break-words whitespace-pre-wrap">{item.text}</p>
                  <div className="mt-1 flex flex-wrap gap-1.5 empty:hidden">
                    {item.files.map((file) => <Pill key={file.url} size="sm" tone="sky">{FILE_LABEL[file.kind] ?? 'File'} link</Pill>)}
                    {item.repaired && <Pill size="sm" tone="mint">Repaired</Pill>}
                    {item.html && <Pill size="sm" tone="lavender">Formatting converted</Pill>}
                  </div>
                </td>
                <td className={cn(cellClass, 'pr-6.5 align-top')}>{item.status ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

/** Date settings, when the file leaves them open or the preview shows the wrong times. */
function SettingsForm({ item, action }) {
  const [timezone, setTimezone] = useState(item.settings.timezone)
  const [dateOrder, setDateOrder] = useState(item.settings.dateOrder)
  return (
    <div className="flex flex-wrap items-end gap-4">
      <FormField id="wh-d-zone" label="Times in the file are in">
        <Select id="wh-d-zone" value={timezone} onChange={(event) => setTimezone(event.target.value)}>
          {TIMEZONES.map(({ key, label }) => <option key={key} value={key}>{label}</option>)}
        </Select>
      </FormField>
      <FormField id="wh-d-order" label="Dates are written">
        <Select id="wh-d-order" value={dateOrder} onChange={(event) => setDateOrder(event.target.value)}>
          {DATE_ORDERS.map(({ key, label }) => <option key={key} value={key}>{label}</option>)}
        </Select>
      </FormField>
      <Button variant="secondary" size="lg" onClick={() => action.mutate({ action: 'check', body: { timezone, dateOrder } })} disabled={action.isPending}>
        Check again
      </Button>
    </div>
  )
}

/** One file: its dry run, the import, decisions and the rollback. */
export function HistoryImportDetail({ id, brands, onBack }) {
  const toast = useToast()
  const query = useHistoryImport(id)
  const action = useHistoryAction(id)
  const [confirmed, setConfirmed] = useState(false)
  const [asking, setAsking] = useState(null) // 'start' | 'rollback' | 'cancel'

  const back = (
    <Button variant="ghost" size="sm" onClick={onBack} className="w-fit">
      <ChevronLeftIcon size={16} /> All files
    </Button>
  )
  if (query.isPending) return <div className="flex flex-col gap-4">{back}<Skeleton className="h-80 w-full rounded-section" /></div>
  if (query.isError) return <div className="flex flex-col gap-4">{back}<Alert>{query.error.message}</Alert></div>

  const { import: item, sample, issues, review } = query.data
  const brand = brands.find((entry) => entry.key === item.brand)?.label ?? item.brand
  const status = IMPORT_STATUS[item.status]
  const working = isWorking(item)
  // After "Roll back" the numbers of the import no longer describe what is in the CRM.
  const counts = item.status === 'rolled_back' ? null : (item.result ?? item.check)
  const imported = Boolean(item.result)
  const blocked = item.warnings.some((warning) => warning.code === BLOCKING_WARNING)
  const canStart = ['ready', 'stopped'].includes(item.status)
  const canCancel = ['uploading', 'checking', 'needs_settings', 'ready', 'failed'].includes(item.status)
  const canRollBack = ['completed', 'stopped'].includes(item.status)

  function run(name, body) {
    action.mutate(
      { action: name, body },
      {
        onSuccess: () => setAsking(null),
        onError: (error) => {
          setAsking(null)
          toast.error('Couldn’t do that', error.message)
        },
      },
    )
  }

  async function download() {
    try {
      saveFile(await historyReport(id), `chat-history-${item.brand}-report.csv`)
    } catch (error) {
      toast.error('Couldn’t download', error.message)
    }
  }

  return (
    <div className="flex flex-col gap-5">
      {back}
      <Card className="gap-6">
        <CardHeader
          title={
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="text-[1.0625rem] font-bold break-all">{item.fileName}</h2>
              <Pill tone={status.tone}>{status.label}</Pill>
            </div>
          }
          subtitle={`${brand}, uploaded by ${item.createdBy?.name ?? 'someone'} on ${formatDateTime(item.createdAt)}`}
          action={
            <div className="flex flex-wrap gap-2.5">
              {item.status === 'importing' && <Button variant="secondary" onClick={() => run('stop')} disabled={action.isPending}>Stop</Button>}
              {canCancel && <Button variant="secondary" onClick={() => setAsking('cancel')} disabled={action.isPending}>Cancel</Button>}
              {canRollBack && <Button variant="secondary" onClick={() => setAsking('rollback')} disabled={action.isPending}>Roll back</Button>}
              {canStart && (
                <Button onClick={() => setAsking('start')} disabled={blocked || (item.warnings.length > 0 && !confirmed) || action.isPending}>
                  {item.status === 'stopped' ? 'Continue' : 'Import'}
                </Button>
              )}
            </div>
          }
        />

        {working && (
          <div className="flex flex-col gap-2" role="status">
            <p className="text-[0.84375rem] text-ink-2">{WORKING_TEXT[item.status]}</p>
            {item.status === 'rolling_back' ? (
              <p className="text-[0.8125rem] text-muted tabular-nums">{number(item.removed)} messages removed</p>
            ) : (
              <>
                <ProgressBar value={item.progress.total ? item.progress.done / item.progress.total : 0} label={status.label} />
                <p className="text-[0.8125rem] text-muted tabular-nums">{number(item.progress.done)} of {number(item.progress.total)} rows</p>
              </>
            )}
          </div>
        )}
        {item.error && <Alert tone={item.status === 'failed' ? 'error' : 'warning'}>{item.error}</Alert>}
        {item.status === 'uploading' && <Alert tone="warning">This file didn’t finish uploading. Cancel it and choose the file again.</Alert>}
        {item.status === 'rolled_back' && (
          <Alert tone="info">
            Rolled back by {item.rolledBackBy?.name ?? 'someone'} on {formatDateTime(item.rolledBackAt)}: {number(item.removed)} messages removed. Live chats weren’t touched. To import the file again, upload it again.
          </Alert>
        )}

        {canStart && item.warnings.length > 0 && (
          <Alert tone="warning">
            <ul className="flex flex-col gap-1.5">
              {item.warnings.map((warning) => (
                <li key={warning.code} className="flex gap-2"><AlertIcon size={16} className="mt-0.5 flex-none" /> {warning.message}</li>
              ))}
            </ul>
            {blocked ? (
              <p className="mt-2">It can’t be imported here. Roll the other brand’s import back first if that one was the mistake.</p>
            ) : (
              <label className="mt-3 flex cursor-pointer items-center gap-2.5">
                <Checkbox checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />
                I checked this and the file is right
              </label>
            )}
          </Alert>
        )}

        {counts && !(item.status === 'checking') && (
          <>
            <p className="text-[0.84375rem] text-ink-2">
              {counts.from && <>Messages from <b>{formatDateTime(counts.from)}</b> to <b>{formatDateTime(counts.to)}</b>. </>}
              {!imported && item.check?.storageMb !== undefined && <>Needs about <b>{item.check.storageMb} MB</b> of database space.</>}
            </p>
            <Results counts={imported ? { ...counts, people: item.check?.people } : counts} imported={imported} />
            {item.check?.links?.length > 0 && <Links links={item.check.links} />}
          </>
        )}

        {['needs_settings', 'ready', 'failed'].includes(item.status) && <SettingsForm key={item.status} item={item} action={action} />}
        {item.status === 'ready' && sample.length > 0 && <Preview sample={sample} />}
      </Card>

      {canRollBack && review.length > 0 && <HistoryReview id={id} reasons={review} action={action} />}

      {issues.length > 0 && !working && (
        <Card className="gap-4">
          <CardHeader
            title="Error report"
            subtitle="Row numbers and reasons, without phone numbers or message text."
            action={<Button variant="secondary" size="sm" onClick={download}><DownloadIcon size={16} /> Download all</Button>}
          />
          <ul className="flex flex-col divide-y divide-line-soft text-[0.84375rem]">
            {issues.map((issue) => (
              <li key={`${issue.row}-${issue.message}`} className="flex flex-wrap items-baseline gap-x-4 gap-y-1 py-2">
                <span className="w-24 text-muted tabular-nums">Row {number(issue.row)}</span>
                <Pill size="sm" tone={issue.level === 'error' ? 'rose' : 'neutral'}>{issue.level === 'error' ? 'Not imported' : 'Note'}</Pill>
                <span className="min-w-0 flex-1">{issue.message}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <ConfirmDialog
        open={asking === 'start'}
        onClose={() => setAsking(null)}
        onConfirm={() => run('start', confirmed ? { confirmWarnings: true } : {})}
        busy={action.isPending}
        title={item.status === 'stopped' ? 'Continue this import?' : `Import into ${brand}?`}
        confirmLabel={item.status === 'stopped' ? 'Continue' : 'Import'}
      >
        {number(item.check?.imported)} old messages go into {brand}’s chats, marked as ConvertWay history. Nothing is sent, nobody is notified and no leads are made. You can roll it back later.
      </ConfirmDialog>
      <ConfirmDialog
        open={asking === 'rollback'}
        onClose={() => setAsking(null)}
        onConfirm={() => run('rollback')}
        busy={action.isPending}
        tone="danger"
        title="Roll this file back?"
        confirmLabel="Roll back"
      >
        The {number(item.result?.imported)} messages this file brought in are removed again. Messages that another imported file also has stay. Live chats, leads and consent aren’t touched.
      </ConfirmDialog>
      <ConfirmDialog
        open={asking === 'cancel'}
        onClose={() => setAsking(null)}
        onConfirm={() => run('cancel')}
        busy={action.isPending}
        title="Cancel this file?"
        confirmLabel="Cancel the file"
        cancelLabel="Keep it"
      >
        The uploaded file is deleted from the server. Nothing was imported from it.
      </ConfirmDialog>
    </div>
  )
}
