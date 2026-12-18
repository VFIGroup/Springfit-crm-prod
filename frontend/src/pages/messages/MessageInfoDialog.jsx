import { useMessageInfo } from '../../api/chat'
import { CheckIcon, DoubleCheckIcon } from '../../components/icons'
import { Dialog } from '../../components/ui/Dialog'
import { Skeleton } from '../../components/ui/Skeleton'
import { formatDateTime } from '../../lib/format'
import { ChatAvatar } from './ChatAvatar'
import { previewFor } from './chatFormat'

function PersonRow({ person, detail }) {
  return (
    <li className="flex items-center gap-3 py-2">
      <ChatAvatar person={person} size="lg" showOnline={false} />
      <span className="min-w-0 flex-1 truncate text-[0.90625rem] font-semibold">{person.name}</span>
      {detail && <span className="flex-none text-[0.75rem] text-muted">{detail}</span>}
    </li>
  )
}

/** Who has seen one of your messages, and who has not yet. */
export function MessageInfoDialog({ message, onClose }) {
  const info = useMessageInfo(message.id)
  return (
    <Dialog open onClose={onClose} title="Message info" size="sm">
      <div className="flex flex-col gap-4">
        <p className="line-clamp-3 rounded-xl border-l-[3px] border-accent-ink bg-page px-3 py-2 text-[0.8125rem] break-words text-ink-3">{previewFor(message) || 'Message'}</p>
        {info.isLoading ? (
          <div className="flex flex-col gap-3" aria-busy="true">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </div>
        ) : info.isError ? (
          <p role="alert" className="text-[0.84375rem] text-rose-ink">Could not load the details.</p>
        ) : (
          <>
            <section aria-label="Seen by">
              <h3 className="flex items-center gap-1.5 text-[0.78125rem] font-bold text-mint-ink">
                <DoubleCheckIcon size={16} /> Seen by {info.data.seen.length}
              </h3>
              <ul className="divide-y divide-line-soft">
                {info.data.seen.map((person) => (
                  <PersonRow key={person.id} person={person} detail={formatDateTime(person.at)} />
                ))}
              </ul>
              {info.data.seen.length === 0 && <p className="py-2 text-[0.84375rem] text-muted">Nobody yet.</p>}
            </section>
            {info.data.notYet.length > 0 && (
              <section aria-label="Not seen yet">
                <h3 className="flex items-center gap-1.5 text-[0.78125rem] font-bold text-muted">
                  <CheckIcon size={15} /> Not seen yet ({info.data.notYet.length})
                </h3>
                <ul className="divide-y divide-line-soft">
                  {info.data.notYet.map((person) => (
                    <PersonRow key={person.id} person={person} />
                  ))}
                </ul>
              </section>
            )}
          </>
        )}
      </div>
    </Dialog>
  )
}
