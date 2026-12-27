import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { audienceKeys } from '../../../api/audience'
import { queryKeys } from '../../../api/keys'
import { useToast } from '../../../components/toast/useToast'
import { Alert } from '../../../components/ui/Alert'
import { Button } from '../../../components/ui/Button'
import { Checkbox } from '../../../components/ui/Checkbox'
import { Dialog } from '../../../components/ui/Dialog'
import { Skeleton } from '../../../components/ui/Skeleton'
import { api } from '../../../lib/api'
import { cn } from '../../../lib/cn'
import { formatDateTime, formatRelativeTime } from '../../../lib/format'
import { focusRing } from '../../../lib/styles'
import { ConsentPill } from './audienceBits'

/** The person's marketing consent for this chat's brand, and whether it can be asked now. */
function useChatConsent(leadId, { enabled = true } = {}) {
  return useQuery({
    queryKey: ['whatsapp-consent', leadId],
    queryFn: ({ signal }) => api.get(`/whatsapp/leads/${leadId}/consent`, { signal }).then((res) => res.data),
    enabled: enabled && Boolean(leadId),
    staleTime: 30_000,
  })
}

/**
 * "Ask for marketing consent" in a WhatsApp chat: sends the brand's saved wording with two reply
 * buttons. Only the person's own "Yes" tap opts them in (backend: consent-prompt.service.js).
 */
export function ConsentRequestDialog({ leadId, onClose }) {
  const toast = useToast()
  const queryClient = useQueryClient()
  const consent = useChatConsent(leadId)
  const [confirmed, setConfirmed] = useState(false)
  const send = useMutation({
    mutationFn: (body) => api.post(`/whatsapp/leads/${leadId}/consent`, body).then((res) => res.data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['whatsapp-consent', leadId] })
      queryClient.invalidateQueries({ queryKey: queryKeys.whatsappChat(leadId) })
      queryClient.invalidateQueries({ queryKey: audienceKeys.all })
    },
  })
  const data = consent.data
  const needsConfirm = Boolean(data?.needsResubscribeConfirm)

  async function ask() {
    try {
      await send.mutateAsync(needsConfirm ? { resubscribeRequest: true } : {})
      toast.success('Consent request sent', 'They’ll see two buttons. Only a “Yes” opts them in.')
      onClose()
    } catch (error) {
      toast.error('Couldn’t send the request', error.message)
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      busy={send.isPending}
      title="Ask for marketing consent"
      description="Asks this person, in this chat, whether the brand may send them offers and news on WhatsApp."
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={send.isPending}>{data?.canAsk ? 'Cancel' : 'Close'}</Button>
          {data?.canAsk && (
            <Button onClick={ask} loading={send.isPending} disabled={needsConfirm && !confirmed}>Send request</Button>
          )}
        </>
      }
    >
      {consent.isError ? (
        <Alert>{consent.error.message}</Alert>
      ) : !data ? (
        <Skeleton className="h-32 rounded-xl" />
      ) : (
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center gap-2 text-[0.84375rem]">
            <span className="text-ink-2">Marketing consent:</span>
            <ConsentPill status={data.consent.status} />
            {data.consent.status === 'opted_in' && data.consent.capturedAt && <span className="text-muted">since {formatDateTime(data.consent.capturedAt)}</span>}
            {data.consent.status === 'opted_out' && data.consent.optedOutAt && <span className="text-muted">since {formatDateTime(data.consent.optedOutAt)}</span>}
            {data.consent.declinedAt && <span className="text-muted">· said no {formatRelativeTime(data.consent.declinedAt)}</span>}
          </div>

          {!data.canAsk && <Alert tone={data.reason === 'opted_in' ? 'success' : 'info'}>{data.message}</Alert>}

          {data.wording && (
            <div className="flex flex-col gap-2 rounded-xl border border-line-soft bg-page/60 p-4" aria-label="What they will see">
              <span className="text-[0.75rem] font-semibold text-muted uppercase">What they will see · version {data.wording.version}</span>
              <div className="max-w-sm rounded-2xl rounded-tl-sm bg-surface px-3.5 py-2.5 text-[0.875rem] shadow-xs">{data.wording.text}</div>
              <div className="flex max-w-sm gap-2">
                {[data.wording.yesLabel, data.wording.noLabel].map((label) => (
                  <span key={label} className="flex-1 rounded-xl bg-surface px-3 py-2 text-center text-[0.8125rem] font-semibold text-accent-ink shadow-xs">{label}</span>
                ))}
              </div>
            </div>
          )}

          {data.canAsk && needsConfirm && (
            <Alert tone="warning">
              <span className="flex flex-col gap-2">
                <span>This person opted out. Only ask again if they asked to hear from the brand again; a “Yes” on this request re-subscribes them.</span>
                <label className="flex items-center gap-2 font-semibold">
                  <Checkbox checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />
                  They asked to get WhatsApp offers again
                </label>
              </span>
            </Alert>
          )}

          {data.lastPrompt && (
            <p className="text-[0.8125rem] text-muted">
              Last request {formatRelativeTime(data.lastPrompt.sentAt)}:{' '}
              {{ answered_yes: 'said yes', answered_no: 'said no', expired: 'no answer', failed: 'not delivered', sent: 'waiting', sending: 'sending' }[data.lastPrompt.status] ?? data.lastPrompt.status}.
            </p>
          )}
          <p className="text-[0.78125rem] text-muted">Replies and order or service messages never need this consent.</p>
        </div>
      )}
    </Dialog>
  )
}

/** The small link under the chat's composer. */
export function ConsentRequestLink({ leadId, onOpen }) {
  const consent = useChatConsent(leadId)
  const data = consent.data
  if (!data || data.reason === 'no_wording' || data.reason === 'manual_off') return null
  const label = data.consent.status === 'opted_in' ? 'Opted in to offers' : data.reason === 'pending' ? 'Consent asked' : 'Ask for marketing consent'
  return (
    <button type="button" onClick={onOpen} className={cn('cursor-pointer font-semibold text-accent-ink hover:underline', focusRing)}>
      {label}
    </button>
  )
}
