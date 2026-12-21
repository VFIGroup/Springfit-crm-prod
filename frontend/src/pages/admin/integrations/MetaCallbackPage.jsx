import { useEffect, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { useConnectMetaPages, useFinishMetaLogin, useMetaLoginSession } from '../../../api/integrations'
import { useLeadConfig } from '../../../api/leads'
import { AlertIcon } from '../../../components/icons'
import { useToast } from '../../../components/toast/useToast'
import { Alert } from '../../../components/ui/Alert'
import { Button } from '../../../components/ui/Button'
import { ButtonLink } from '../../../components/ui/ButtonLink'
import { Card, CardHeader } from '../../../components/ui/Card'
import { Checkbox } from '../../../components/ui/Checkbox'
import { EmptyState } from '../../../components/ui/EmptyState'
import { Pill } from '../../../components/ui/Pill'
import { Select } from '../../../components/ui/Select'
import { Skeleton } from '../../../components/ui/Skeleton'
import { cn } from '../../../lib/cn'
import { guessBrand } from './metaStatus'

// A sign-in code works once. React's StrictMode runs effects twice in development, so remember
// which ones were already sent (per page load).
const sentStates = new Map()

/** Swaps Facebook's code for the list of pages (once), then keeps only the session id in the URL. */
function useLoginSession() {
  const [params, setParams] = useSearchParams()
  const code = params.get('code')
  const state = params.get('state')
  const facebookError = params.get('error_description') ?? params.get('error')
  const sessionId = params.get('session')
  const finish = useFinishMetaLogin()
  const [finishError, setFinishError] = useState(null)
  const started = useRef(false)

  useEffect(() => {
    if (!code || !state || started.current) return
    started.current = true
    let pending = sentStates.get(state)
    if (!pending) {
      pending = finish.mutateAsync({ code, state })
      sentStates.set(state, pending)
    }
    pending
      .then((session) => setParams({ session: session.id }, { replace: true }))
      .catch((error) => setFinishError(error))
  }, [code, state, finish, setParams])

  const session = useMetaLoginSession(sessionId)
  const nothingToFinish =
    !code && !sessionId && !facebookError ? new Error('Start from “Connect a page” on the Integrations screen.') : null
  return {
    facebookError,
    error: finishError ?? session.error ?? nothingToFinish,
    loading: Boolean(code) || (Boolean(sessionId) && session.isPending),
    session: session.data,
  }
}

function PageRow({ page, choice, brands, onChange }) {
  const blockedReason = page.usesSystemUser
    ? 'Already connected through our Business Manager'
    : !page.hasToken
      ? 'This account has no role on the page'
      : null
  const id = `page-${page.pageId}`

  return (
    <li
      className={cn(
        'flex flex-wrap items-center gap-3 border-t border-line-soft px-6 py-4 first:border-t-0',
        blockedReason && 'bg-page/50',
      )}
    >
      <Checkbox
        id={id}
        checked={Boolean(choice)}
        disabled={Boolean(blockedReason)}
        onChange={(event) => onChange(event.target.checked ? { brand: guessBrand(page.name, brands) } : null)}
      />
      <label htmlFor={id} className={cn('flex min-w-0 flex-1 flex-col gap-0.5', !blockedReason && 'cursor-pointer')}>
        <span className="flex flex-wrap items-center gap-2 font-semibold">
          {page.name ?? page.pageId}
          {page.tasks.includes('MANAGE_LEADS') && <Pill tone="mint">Can manage leads</Pill>}
        </span>
        <span className="text-[0.78125rem] text-muted">
          Page {page.pageId}
          {blockedReason && <> · {blockedReason}</>}
        </span>
      </label>
      {choice && (
        <Select
          aria-label={`Brand for ${page.name}`}
          value={choice.brand}
          onChange={(event) => onChange({ brand: event.target.value })}
          wrapperClassName="w-48"
          className="h-10"
          aria-invalid={!choice.brand || undefined}
        >
          <option value="">Choose a brand…</option>
          {brands.map((brand) => (
            <option key={brand.key} value={brand.key}>
              {brand.label}
            </option>
          ))}
        </Select>
      )}
    </li>
  )
}

/** /admin/integrations/meta/callback: Facebook sends the admin here after signing in. */
export function MetaCallbackPage() {
  const navigate = useNavigate()
  const toast = useToast()
  const { facebookError, error, loading, session } = useLoginSession()
  const { data: leadConfig } = useLeadConfig()
  const brands = leadConfig?.brands ?? []
  const connect = useConnectMetaPages()
  const [choices, setChoices] = useState({}) // pageId -> { brand }

  const selected = Object.entries(choices).filter(([, choice]) => choice)
  const missingBrand = selected.some(([, choice]) => !choice.brand)

  async function save() {
    try {
      const pages = await connect.mutateAsync({
        sessionId: session.id,
        pages: selected.map(([pageId, choice]) => ({ pageId, brand: choice.brand })),
      })
      const problems = pages.filter((page) => page.status !== 'active')
      if (problems.length === 0) toast.success(`${pages.length === 1 ? 'Page' : 'Pages'} connected`, 'New leads now come in live.')
      else toast.error('Connected, but there’s a problem', 'See the details on the Integrations screen.')
      navigate('/developer/integrations', { replace: true })
    } catch {
      // shown below
    }
  }

  if (facebookError) {
    return (
      <Card>
        <EmptyState
          icon={AlertIcon}
          tone="rose"
          title="Facebook Login was cancelled"
          description={facebookError}
          action={<ButtonLink to="/developer/integrations" variant="secondary">Back to Integrations</ButtonLink>}
        />
      </Card>
    )
  }

  if (error) {
    return (
      <Card>
        <EmptyState
          icon={AlertIcon}
          tone="rose"
          title="Couldn’t finish connecting"
          description={error.message}
          action={<ButtonLink to="/developer/integrations" variant="secondary">Back to Integrations</ButtonLink>}
        />
      </Card>
    )
  }

  if (loading || !session) {
    return (
      <Card className="gap-4">
        <Skeleton className="h-5 w-64" />
        <Skeleton className="h-4 w-96" />
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-12 w-full" />
      </Card>
    )
  }

  return (
    <Card className="gap-0 px-0 py-0">
      <CardHeader
        className="px-6 py-6"
        title="Choose the pages to connect"
        subtitle={`Signed in with Facebook as ${session.facebookUser?.name ?? 'unknown'}. Pick each page’s brand.`}
      />
      {session.pages.length === 0 ? (
        <EmptyState
          icon={AlertIcon}
          title="This Facebook account manages no pages"
          description="Sign in with an account that has a role on the page (Page settings → Page access)."
          action={<ButtonLink to="/developer/integrations" variant="secondary">Back to Integrations</ButtonLink>}
        />
      ) : (
        <>
          <ul className="border-t border-line-soft">
            {session.pages.map((page) => (
              <PageRow
                key={page.pageId}
                page={page}
                brands={brands}
                choice={choices[page.pageId]}
                onChange={(choice) => setChoices((current) => ({ ...current, [page.pageId]: choice }))}
              />
            ))}
          </ul>
          <div className="flex flex-col gap-3 border-t border-line-soft px-6 py-5">
            {connect.error && <Alert>{connect.error.message}</Alert>}
            <div className="flex flex-wrap items-center justify-end gap-2.5">
              <ButtonLink to="/developer/integrations" variant="secondary">
                Cancel
              </ButtonLink>
              <Button onClick={save} loading={connect.isPending} disabled={selected.length === 0 || missingBrand}>
                Connect {selected.length > 1 ? `${selected.length} pages` : 'page'}
              </Button>
            </div>
          </div>
        </>
      )}
    </Card>
  )
}
