import { useState } from 'react'
import { useCallingStatus, useIvrAgents, useLinkIvrAgent } from '../../api/ivr'
import { AlertIcon, CheckCircleIcon, PhoneIcon } from '../../components/icons'
import { useToast } from '../../components/toast/useToast'
import { useConfirm } from '../../components/confirm/useConfirm'
import { Alert } from '../../components/ui/Alert'
import { Avatar } from '../../components/ui/Avatar'
import { Button } from '../../components/ui/Button'
import { Card, CardHeader } from '../../components/ui/Card'
import { Dialog } from '../../components/ui/Dialog'
import { EmptyState } from '../../components/ui/EmptyState'
import { Pill } from '../../components/ui/Pill'
import { Skeleton } from '../../components/ui/Skeleton'
import { formatRelativeTime, plural } from '../../lib/format'
import { brandColor } from '../distribution/distributionFormat'
import { toneFor, useLeadLookups } from '../leads/leadFormat'
import { PersonPicker } from './PersonPicker'

const MATCHED_BY = { email: 'Same email', phone: 'Same phone', manual: 'Linked by hand' }

function LinkDialog({ agent, people, onClose }) {
  const toast = useToast()
  const confirm = useConfirm()
  const link = useLinkIvrAgent()
  const [userId, setUserId] = useState(agent.user?.id ?? agent.suggestions[0]?.id ?? null)
  const [error, setError] = useState('')

  async function save() {
    setError('')
    if (agent.user && agent.user.id !== userId) {
      const next = people?.find((person) => person.id === userId)
      const ok = await confirm({
        title: `Move ${agent.name} to ${next?.name ?? 'someone else'}?`,
        body: `Calls ${agent.name} answers will go to ${next?.name ?? 'them'} instead of ${agent.user.name}. Leads ${agent.user.name} already has stay with them.`,
        confirmLabel: 'Change link',
      })
      if (!ok) return
    }
    try {
      const result = await link.mutateAsync({ agentId: agent.id, userId })
      toast.success('Linked', result.message)
      onClose()
    } catch (err) {
      setError(err.message)
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title={`Who is “${agent.name}” in the CRM?`}
      description="Calls this agent answers go straight to that person as their leads, including answered calls waiting now."
      size="md"
      busy={link.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={link.isPending}>
            Cancel
          </Button>
          <Button onClick={save} loading={link.isPending} disabled={!userId}>
            Link
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        {error && <Alert>{error}</Alert>}
        <PersonPicker
          query={{ data: people, isPending: false, isError: false }}
          value={userId}
          onChange={setUserId}
          label="People"
          emptyTitle="Nobody can take leads yet"
          emptyText="Add salespeople in Users and roles."
          sortFirst={(person) => agent.suggestions.some((suggestion) => suggestion.id === person.id)}
        />
      </div>
    </Dialog>
  )
}

function AgentRow({ agent, lookups, onLink }) {
  const toast = useToast()
  const confirm = useConfirm()
  const link = useLinkIvrAgent()

  async function quickLink(person) {
    try {
      const result = await link.mutateAsync({ agentId: agent.id, userId: person.id })
      toast.success('Linked', result.message)
    } catch (err) {
      toast.error('Couldn’t link', err.message)
    }
  }

  async function unlink() {
    const done = await confirm({
      title: `Unlink ${agent.name}?`,
      body: `New calls ${agent.name} answers will wait in the Missed IVR lists instead of going to ${agent.user?.name ?? 'their CRM person'}.`,
      confirmLabel: 'Unlink',
      tone: 'danger',
      action: () => link.mutateAsync({ agentId: agent.id, userId: null }),
    })
    if (done) toast.success('Unlinked', `New calls ${agent.name} answers wait in the Missed IVR lists.`)
  }

  return (
    <li className="flex flex-wrap items-center gap-x-5 gap-y-2 px-5 py-3.5">
      <div className="flex min-w-48 flex-1 items-center gap-3">
        <span className="flex size-9 flex-none items-center justify-center rounded-xl bg-sky text-sky-ink">
          <PhoneIcon size={16} />
        </span>
        <div className="flex min-w-0 flex-col">
          <span className="truncate text-sm font-bold text-ink">{agent.name}</span>
          <span className="flex flex-wrap items-center gap-x-2 text-xs text-muted">
            {agent.brands.map((brand) => (
              <span key={brand} className="inline-flex items-center gap-1">
                <span className="size-1.5 rounded-full" style={{ background: brandColor(brand) }} aria-hidden="true" />
                {lookups.brand(brand)}
              </span>
            ))}
            <span>
              {plural(agent.answered, 'call')} answered
              {agent.lastSeenAt && ` · last ${formatRelativeTime(agent.lastSeenAt)}`}
            </span>
          </span>
        </div>
      </div>

      <div className="flex min-w-60 flex-[1.3] flex-wrap items-center justify-end gap-2">
        {agent.waiting > 0 && (
          <Pill tone="peach" size="sm">
            {plural(agent.waiting, 'answered call')} waiting
          </Pill>
        )}
        {agent.isAi ? (
          <span className="text-[0.8125rem] text-muted">The AI, not a person: its calls wait for a call back</span>
        ) : agent.user ? (
          <>
            <span className="flex items-center gap-2">
              <Avatar name={agent.user.name} userId={agent.user.id} tone={toneFor(agent.user.id)} size="sm" />
              <span className="flex flex-col">
                <span className="text-[0.8125rem] font-semibold text-ink">{agent.user.name}</span>
                <span className="flex items-center gap-1 text-[0.6875rem] text-mint-ink">
                  <CheckCircleIcon size={11} />
                  {MATCHED_BY[agent.matchedBy] ?? 'Linked'}
                </span>
              </span>
            </span>
            <Button variant="ghost" size="sm" className="h-8 rounded-lg px-2.5" onClick={onLink}>
              Change
            </Button>
            <Button variant="ghost" size="sm" className="h-8 rounded-lg px-2.5 text-muted" onClick={unlink} loading={link.isPending}>
              Unlink
            </Button>
          </>
        ) : (
          <>
            {agent.suggestions.map((person) => (
              <Button
                key={person.id}
                variant="soft"
                size="sm"
                className="h-8 rounded-lg px-2.5 text-[0.78125rem]"
                disabled={link.isPending}
                onClick={() => quickLink(person)}
                title={person.team ? `${person.name} · ${person.team}` : person.name}
              >
                Is {person.name}?
              </Button>
            ))}
            <Button size="sm" className="h-8 rounded-lg px-3" onClick={onLink}>
              Link to a person
            </Button>
          </>
        )}
      </div>
    </li>
  )
}

/**
 * IVR agents (Super Admin): the MyOperator agents who answer calls, and who each one is in the CRM.
 * Answered calls go straight to that person. Agents with the same email or phone as a CRM person
 * are linked automatically; the rest are linked here once.
 */
export function AgentLinks() {
  const agents = useIvrAgents()
  const lookups = useLeadLookups()
  const [linking, setLinking] = useState(null)
  const people = (agents.data?.people ?? []).map((person) => ({
    ...person,
    team: person.team ? { name: person.team } : null,
  }))
  const list = agents.data?.agents ?? []
  const unlinked = list.filter((agent) => !agent.user && !agent.isAi).length
  // Calling customers from the CRM is off until a brand is set up (docs/calls.md).
  const canCallOut = (useCallingStatus().data?.brands.length ?? 0) > 0

  return (
    <Card className="gap-0 px-0 py-0">
      <CardHeader
        className="border-b border-line-soft px-5 py-4"
        title="IVR agents"
        subtitle={
          unlinked > 0
            ? `${plural(unlinked, 'agent')} not linked yet. Until then, the calls they answer wait in the sales teams’ Missed IVR lists${canCallOut ? ', and they can’t call customers from the CRM' : ''}.`
            : `Each agent’s answered calls go straight to the CRM person they are linked to${canCallOut ? ', who can also call customers from the CRM' : ''}.`
        }
      />
      {agents.isPending ? (
        <div className="flex flex-col gap-2 p-5">
          {Array.from({ length: 4 }, (_, index) => (
            <Skeleton key={index} className="h-14 w-full rounded-xl" />
          ))}
        </div>
      ) : agents.isError ? (
        <EmptyState icon={AlertIcon} tone="rose" title="Couldn’t load agents" description={agents.error.message} />
      ) : list.length === 0 ? (
        <EmptyState
          icon={PhoneIcon}
          title="No answered calls yet"
          description="Agents appear here after they answer their first IVR call."
        />
      ) : (
        <ul className="flex flex-col divide-y divide-line-soft">
          {list.map((agent) => (
            <AgentRow key={agent.id} agent={agent} lookups={lookups} onLink={() => setLinking(agent)} />
          ))}
        </ul>
      )}
      {linking && <LinkDialog agent={linking} people={people} onClose={() => setLinking(null)} />}
    </Card>
  )
}
