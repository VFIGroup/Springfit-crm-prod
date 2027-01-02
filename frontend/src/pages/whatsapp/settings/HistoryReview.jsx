import { useState } from 'react'
import { reviewFilePath, useHistoryReview } from '../../../api/chatHistory'
import { useToast } from '../../../components/toast/useToast'
import { Alert } from '../../../components/ui/Alert'
import { Button } from '../../../components/ui/Button'
import { Card, CardHeader } from '../../../components/ui/Card'
import { ConfirmDialog } from '../../../components/ui/ConfirmDialog'
import { Pagination } from '../../../components/ui/Pagination'
import { Select } from '../../../components/ui/Select'
import { Skeleton } from '../../../components/ui/Skeleton'
import { formatDateTime, plural } from '../../../lib/format'
import { HistoryFile } from '../HistoryFile'
import { CATEGORY_LABEL, number } from './historyFormat'

const PAGE_SIZE = 10

function Side({ title, at, text, note, children }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-control bg-page/60 px-3.5 py-2.5">
      <span className="text-[0.75rem] font-semibold text-muted">{title}</span>
      <span className="text-[0.75rem] text-muted">{at ? formatDateTime(at) : ''}</span>
      {children}
      <p className="line-clamp-6 text-[0.84375rem] break-words whitespace-pre-wrap">{text || <i className="text-muted">No text</i>}</p>
      {note && <span className="text-[0.75rem] text-muted">{note}</span>}
    </div>
  )
}

/** Messages that may already be in the CRM. They stay out of the chats until someone decides. */
export function HistoryReview({ id, reasons, action }) {
  const toast = useToast()
  const [reason, setReason] = useState('')
  const [page, setPage] = useState(1)
  const [asking, setAsking] = useState(null) // 'import' | 'skip', for all that are listed
  const list = useHistoryReview(id, { reason, page, limit: PAGE_SIZE })
  const total = reasons.filter((item) => !reason || item.reason === reason).reduce((sum, item) => sum + item.count, 0)

  function decide(which, decision) {
    action.mutate(
      { action: 'review', body: { ...which, decision } },
      {
        onSuccess: (data) => {
          toast.success(decision === 'import' ? `${plural(data.decided, 'message')} imported` : `${plural(data.decided, 'message')} left out`)
          setPage(1)
        },
        onError: (error) => toast.error('Couldn’t save that', error.message),
        onSettled: () => setAsking(null),
      },
    )
  }

  return (
    <Card className="gap-5">
      <CardHeader
        title="Need your decision"
        subtitle="These may be the same as a message the CRM already has. They aren’t in the chats yet."
        action={
          <div className="flex flex-wrap gap-2.5">
            <Button variant="secondary" size="sm" onClick={() => setAsking('skip')} disabled={action.isPending}>Leave all out</Button>
            <Button variant="secondary" size="sm" onClick={() => setAsking('import')} disabled={action.isPending}>Import all</Button>
          </div>
        }
      />
      <Select
        variant="filter"
        aria-label="Reason"
        value={reason}
        wrapperClassName="max-w-2xl"
        onChange={(event) => {
          setReason(event.target.value)
          setPage(1)
        }}
      >
        <option value="">All reasons</option>
        {reasons.map((item) => <option key={item.reason} value={item.reason}>{item.label} ({number(item.count)})</option>)}
      </Select>
      {list.isError && <Alert>{list.error.message}</Alert>}
      {list.isPending && <Skeleton className="h-40 w-full rounded-control" />}
      <ul className="flex flex-col gap-4">
        {list.data?.items.map((item) => (
          <li key={item.id} className="flex flex-col gap-3 border-b border-line-soft pb-4 last:border-0 last:pb-0">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="text-[0.84375rem]">
                <b className="tabular-nums">{item.phone}</b>{' '}
                <span className="text-muted">row {number(item.row)}, {item.direction === 'in' ? 'from the customer' : 'from us'}</span>
              </span>
              <div className="flex gap-2">
                <Button variant="ghost" size="sm" onClick={() => decide({ ids: [item.id] }, 'skip')} disabled={action.isPending}>Same, leave out</Button>
                <Button variant="soft" size="sm" onClick={() => decide({ ids: [item.id] }, 'import')} disabled={action.isPending}>Different, import</Button>
              </div>
            </div>
            <div className="grid gap-3 md:grid-cols-2">
              <Side
                title="In the ConvertWay file"
                at={item.at}
                text={item.text}
                note={CATEGORY_LABEL[item.category]}
              >
                {item.files.map((file, index) => (
                  <div key={index} className="w-fit max-w-full rounded-lg bg-bubble-in px-2 text-bubble-ink">
                    <HistoryFile file={file} path={reviewFilePath(item.id, index)} />
                  </div>
                ))}
              </Side>
              <Side
                title="In the CRM"
                at={item.live?.at}
                text={item.live?.text}
                note={item.live ? [item.live.type !== 'text' && item.live.type, item.live.template].filter(Boolean).join(' · ') : 'No longer in the CRM'}
              />
            </div>
          </li>
        ))}
      </ul>
      {list.data && <Pagination {...list.data.pagination} onPageChange={setPage} itemLabel="messages" />}
      <ConfirmDialog
        open={asking !== null}
        onClose={() => setAsking(null)}
        onConfirm={() => decide(reason ? { reason } : { all: true }, asking)}
        busy={action.isPending}
        title={asking === 'import' ? `Import ${plural(total, 'message')}?` : `Leave ${plural(total, 'message')} out?`}
        confirmLabel={asking === 'import' ? 'Import' : 'Leave out'}
      >
        {asking === 'import'
          ? 'Messages the CRM already has would then show twice in the chat.'
          : 'They won’t show in the chats. To decide again, roll the file back and import it again.'}
      </ConfirmDialog>
    </Card>
  )
}
