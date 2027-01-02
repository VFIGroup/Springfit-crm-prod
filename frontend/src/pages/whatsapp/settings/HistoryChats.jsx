import { useState } from 'react'
import { Link } from 'react-router'
import { useHistoryChat, useHistoryChats } from '../../../api/chatHistory'
import { InboxIcon, SearchIcon } from '../../../components/icons'
import { Alert } from '../../../components/ui/Alert'
import { Button } from '../../../components/ui/Button'
import { Card, CardHeader } from '../../../components/ui/Card'
import { Dialog } from '../../../components/ui/Dialog'
import { EmptyState } from '../../../components/ui/EmptyState'
import { Input } from '../../../components/ui/Input'
import { Pagination } from '../../../components/ui/Pagination'
import { Select } from '../../../components/ui/Select'
import { Skeleton } from '../../../components/ui/Skeleton'
import { cn } from '../../../lib/cn'
import { formatDateTime } from '../../../lib/format'
import { focusRing } from '../../../lib/styles'
import { cellClass, headClass } from '../audience/audienceFormat'
import { ReadOnlyMessages } from '../WhatsAppChat'
import { number } from './historyFormat'

const PAGE_SIZE = 25

function ChatDialog({ id, onClose }) {
  const query = useHistoryChat(id)
  const pages = query.data?.pages
  const chat = pages?.[0].chat
  const messages = pages ? [...pages].reverse().flatMap((page) => page.messages) : []
  return (
    <Dialog
      open
      onClose={onClose}
      size="xl"
      title={chat ? chat.phone : 'Imported chat'}
      description={chat ? `${chat.brandLabel}. Imported from ConvertWay, read-only.` : undefined}
    >
      {query.isPending && <Skeleton className="h-96 w-full rounded-control" />}
      {query.isError && <Alert>{query.error.message}</Alert>}
      {pages && (
        <ReadOnlyMessages messages={messages} customerName={chat.phone} className="max-h-[65dvh] rounded-control">
          {query.hasNextPage && (
            <div className="flex justify-center pb-2">
              <Button variant="secondary" size="sm" onClick={() => query.fetchNextPage()} loading={query.isFetchingNextPage}>
                Show earlier
              </Button>
            </div>
          )}
        </ReadOnlyMessages>
      )}
    </Dialog>
  )
}

/** Every imported chat, also of people without a lead. */
export function HistoryChats({ brands, params, update }) {
  const q = params.get('q') ?? ''
  const [typed, setTyped] = useState(q)
  const filters = { page: Number(params.get('page')) || 1, limit: PAGE_SIZE, brand: params.get('brand') ?? '', q }
  const list = useHistoryChats(filters)
  const open = params.get('chat')
  const label = (key) => brands.find((item) => item.key === key)?.label ?? key

  return (
    <Card className="gap-5">
      <CardHeader
        title="Imported chats"
        subtitle="Read-only. People with a lead also have these messages in the lead’s own WhatsApp chat. Opening a chat is logged."
      />
      <form
        className="flex flex-wrap gap-3"
        onSubmit={(event) => {
          event.preventDefault()
          update({ q: typed.trim() })
        }}
      >
        <Select variant="filter" aria-label="Brand" value={filters.brand} onChange={(event) => update({ brand: event.target.value })}>
          <option value="">All brands</option>
          {brands.map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
        </Select>
        <Input
          type="search"
          value={typed}
          onChange={(event) => {
            setTyped(event.target.value)
            if (!event.target.value) update({ q: null })
          }}
          placeholder="Full phone number"
          aria-label="Full phone number"
          className="h-11.5 w-60"
        />
        <Button type="submit" variant="secondary"><SearchIcon size={17} /> Find</Button>
      </form>
      {list.isError && <Alert>{list.error.message}</Alert>}
      {list.isPending && <Skeleton className="h-60 w-full rounded-control" />}
      {list.data?.chats.length === 0 && !list.isError && (
        <EmptyState icon={InboxIcon} title={q ? 'No imported chat with this number' : 'Nothing imported yet'} className="py-10" />
      )}
      {list.data?.chats.length > 0 && (
        <div className="-mx-6.5 overflow-x-auto">
          <table className="w-full min-w-[44rem] border-separate border-spacing-0 text-left text-[0.84375rem]">
            <thead>
              <tr>
                <th scope="col" className={cn(headClass, 'pl-6.5')}>Person</th>
                <th scope="col" className={headClass}>Lead</th>
                <th scope="col" className={headClass}>Brand</th>
                <th scope="col" className={cn(headClass, 'text-right')}>Messages</th>
                <th scope="col" className={cn(headClass, 'text-right')}>From them</th>
                <th scope="col" className={cn(headClass, 'pr-6.5')}>Last message</th>
              </tr>
            </thead>
            <tbody>
              {list.data.chats.map((chat) => (
                <tr key={chat.id} className="hover:bg-page/60">
                  <td className={cn(cellClass, 'pl-6.5 whitespace-nowrap')}>
                    <button type="button" onClick={() => update({ chat: chat.id })} className={cn('cursor-pointer rounded font-semibold text-accent-ink tabular-nums hover:underline', focusRing)}>
                      {chat.phone}
                    </button>
                  </td>
                  <td className={cellClass}>
                    {chat.lead ? <Link to={`/leads?lead=${chat.lead.id}`} className={cn('rounded hover:underline', focusRing)}>{chat.lead.name}</Link> : <span className="text-muted">None</span>}
                  </td>
                  <td className={cn(cellClass, 'whitespace-nowrap')}>{label(chat.brand)}</td>
                  <td className={cn(cellClass, 'text-right tabular-nums')}>{number(chat.messages)}</td>
                  <td className={cn(cellClass, 'text-right tabular-nums')}>{number(chat.incoming)}</td>
                  <td className={cn(cellClass, 'pr-6.5 whitespace-nowrap')}>{formatDateTime(chat.lastAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {list.data && !list.isError && <Pagination {...list.data.pagination} onPageChange={(page) => update({ page: String(page) })} itemLabel="chats" />}
      {open && <ChatDialog key={open} id={open} onClose={() => update({ chat: null })} />}
    </Card>
  )
}
