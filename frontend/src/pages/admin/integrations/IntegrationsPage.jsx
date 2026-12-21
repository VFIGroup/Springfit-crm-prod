import { PageHeader } from '../../../components/PageHeader'
import { useId, useState } from 'react'
import {
  useCheckMetaPage,
  useDisconnectMetaPage,
  useImportMetaPage,
  useMetaIntegration,
  useStartMetaLogin,
} from '../../../api/integrations'
import { useLeadConfig } from '../../../api/leads'
import { AlertIcon, CheckIcon, CloseIcon, DownloadIcon, MegaphoneIcon, PlusIcon, RefreshIcon } from '../../../components/icons'
import { useToast } from '../../../components/toast/useToast'
import { Alert } from '../../../components/ui/Alert'
import { Button } from '../../../components/ui/Button'
import { Card, CardHeader, Eyebrow } from '../../../components/ui/Card'
import { ConfirmDialog } from '../../../components/ui/ConfirmDialog'
import { Dialog } from '../../../components/ui/Dialog'
import { EmptyState } from '../../../components/ui/EmptyState'
import { FormField } from '../../../components/ui/FormField'
import { Input } from '../../../components/ui/Input'
import { Pill } from '../../../components/ui/Pill'
import { Skeleton } from '../../../components/ui/Skeleton'
import { cn } from '../../../lib/cn'
import { formatDate, formatRelativeTime, plural } from '../../../lib/format'
import { EmailCard } from './EmailCard'
import { ShopifyCard } from './ShopifyCard'
import { problemLine, statusInfo } from './metaStatus'

/** Sends the browser to Facebook Login. Used by "Connect a page" and "Reconnect". */
export function useFacebookLogin() {
  const toast = useToast()
  const start = useStartMetaLogin()
  return {
    pending: start.isPending,
    begin: () =>
      start.mutate(undefined, {
        onSuccess: (url) => window.location.assign(url),
        onError: (error) => toast.error('Could not start Facebook Login', error.message),
      }),
  }
}

function brandLabel(brands, key) {
  return brands.find((brand) => brand.key === key)?.label ?? key
}

function CheckChip({ ok, label }) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold',
        ok === true && 'bg-mint text-mint-ink',
        ok === false && 'bg-rose text-rose-ink',
        ok === null && 'bg-neutral text-neutral-ink',
      )}
    >
      {ok === true && <CheckIcon size={13} />}
      {ok === false && <CloseIcon size={13} />}
      {label}
    </span>
  )
}

function ImportSummary({ lastImport }) {
  if (!lastImport) return null
  const { status, counts = {}, error } = lastImport
  const parts = [
    counts.added ? `${counts.added} added to History` : null,
    counts.merged ? `${counts.merged} added to existing leads` : null,
    counts.alreadyIn ? `${counts.alreadyIn} already in` : null,
    counts.failed ? `${counts.failed} failed` : null,
  ].filter(Boolean)

  return (
    <div className="flex flex-col gap-1 text-[0.8125rem]">
      <span className="font-semibold">
        {status === 'running' && `Importing older leads… ${counts.found ?? 0} read so far`}
        {status === 'done' && `Older leads imported ${formatRelativeTime(lastImport.finishedAt)}`}
        {status === 'failed' && 'The last import stopped'}
      </span>
      {parts.length > 0 && <span className="text-muted">{parts.join(' · ')}</span>}
      {status === 'failed' && error && <span className="text-rose-ink">{error}</span>}
    </div>
  )
}

function ImportDialog({ page, onClose }) {
  const id = useId()
  const toast = useToast()
  const importPage = useImportMetaPage()
  const [since, setSince] = useState('')
  const oldest = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)

  async function start() {
    try {
      await importPage.mutateAsync({ pageId: page.pageId, since: since || undefined })
      toast.success('Import started', 'Older leads are being added to History in the background.')
      onClose()
    } catch (error) {
      toast.error('Could not start the import', error.message)
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title={`Import older leads from ${page.pageName ?? page.pageId}`}
      size="sm"
      busy={importPage.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={importPage.isPending}>
            Cancel
          </Button>
          <Button onClick={start} loading={importPage.isPending}>
            Start import
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 text-[0.875rem] leading-relaxed text-ink-2">
        <p>
          Leads submitted before the page was connected ({formatDate(page.connectedAt)}) go into the{' '}
          <b>History</b> tab, like the other brands’ older leads. Meta keeps the last 90 days. Leads already in the
          CRM are skipped, so it’s safe to run again.
        </p>
        <FormField id={id} label="From (optional)" hint="Leave empty for everything Meta still has.">
          <Input
            id={id}
            type="date"
            min={oldest}
            max={new Date(page.connectedAt).toISOString().slice(0, 10)}
            value={since}
            onChange={(event) => setSince(event.target.value)}
          />
        </FormField>
      </div>
    </Dialog>
  )
}

function ConnectedPage({ page, brands, onImport, onDisconnect, reconnect }) {
  const toast = useToast()
  const check = useCheckMetaPage()
  const info = statusInfo(page.status)
  const { lastCheck } = page

  async function runCheck() {
    try {
      const result = await check.mutateAsync(page.pageId)
      if (result.status === 'active') toast.success('All good', `${page.pageName ?? 'The page'} is receiving leads.`)
      else toast.error(statusInfo(result.status).label, problemLine(result.problem))
    } catch (error) {
      toast.error('Check failed', error.message)
    }
  }

  return (
    <li className="flex flex-col gap-4 border-t border-line-soft px-6 py-5 first:border-t-0">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <span className="flex flex-wrap items-center gap-2 text-base font-bold">
            {page.pageName ?? `Page ${page.pageId}`}
            <Pill tone="lavender">{brandLabel(brands, page.brand)}</Pill>
            <Pill tone={info.tone}>{info.label}</Pill>
          </span>
          <span className="text-[0.8125rem] text-muted">
            Page {page.pageId}
            {page.facebookUser && <> · signed in as {page.facebookUser.name}</>}
            {page.connectedBy && <> · connected by {page.connectedBy.name}</>} on {formatDate(page.connectedAt)}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {page.status === 'needs_reconnect' ? (
            <Button size="sm" onClick={reconnect.begin} loading={reconnect.pending}>
              <RefreshIcon size={15} />
              Reconnect
            </Button>
          ) : (
            <Button size="sm" variant="secondary" onClick={runCheck} loading={check.isPending}>
              {!check.isPending && <RefreshIcon size={15} />}
              Check now
            </Button>
          )}
          <Button
            size="sm"
            variant="secondary"
            onClick={() => onImport(page)}
            disabled={page.status === 'needs_reconnect' || page.lastImport?.status === 'running'}
          >
            <DownloadIcon size={15} />
            Import older leads
          </Button>
          <Button size="sm" variant="ghost" className="text-rose-ink hover:bg-rose" onClick={() => onDisconnect(page)}>
            Disconnect
          </Button>
        </div>
      </div>

      {page.status !== 'active' && (
        <Alert tone={page.status === 'needs_reconnect' ? 'error' : 'warning'} className="flex flex-col gap-1.5">
          <span className="font-bold">{info.headline}</span>
          <span>{info.action}</span>
          {page.problem && <span className="font-mono text-xs break-all opacity-90">{problemLine(page.problem)}</span>}
          {page.heldLeads > 0 && <span className="font-semibold">{plural(page.heldLeads, 'lead')} waiting.</span>}
        </Alert>
      )}

      <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
        {lastCheck ? (
          <div className="flex flex-wrap items-center gap-2">
            <CheckChip ok={lastCheck.subscribed} label="Lead notifications" />
            <CheckChip ok={lastCheck.formsReadable} label={`Lead forms${lastCheck.formCount != null ? ` (${lastCheck.formCount})` : ''}`} />
            <CheckChip ok={lastCheck.leadsReadable} label={lastCheck.leadsReadable === null ? 'Leads: none to test yet' : 'Leads readable'} />
            <span className="text-xs text-muted">checked {formatRelativeTime(lastCheck.at)}</span>
          </div>
        ) : (
          <span className="text-[0.8125rem] text-muted">Not checked yet</span>
        )}
        <span className="text-[0.8125rem] text-muted">
          {page.lastLeadAt ? `Last lead ${formatRelativeTime(page.lastLeadAt)}` : 'No live leads yet'}
        </span>
      </div>
      {lastCheck?.error && <p className="text-[0.8125rem] text-muted">Meta didn’t answer everything: {lastCheck.error}</p>}
      <ImportSummary lastImport={page.lastImport} />
    </li>
  )
}

function PagesSkeleton() {
  return (
    <div className="flex flex-col gap-4 px-6 py-5">
      <Skeleton className="h-5 w-56" />
      <Skeleton className="h-4 w-80" />
      <Skeleton className="h-7 w-96" />
    </div>
  )
}

/** Developer → Integrations: Facebook pages connected through Facebook Login. */
export function IntegrationsPage() {
  const toast = useToast()
  const { data, isPending, isError, error, refetch } = useMetaIntegration()
  const { data: leadConfig } = useLeadConfig()
  const brands = leadConfig?.brands ?? []
  const login = useFacebookLogin()
  const disconnect = useDisconnectMetaPage()
  const [importing, setImporting] = useState(null)
  const [disconnecting, setDisconnecting] = useState(null)

  const loginEnabled = data?.login?.enabled
  const systemBrands = [...new Set((data?.systemUserPages ?? []).map((page) => brandLabel(brands, page.brand)))]

  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="Integrations" eyebrow="Developer · email, online stores and Facebook pages" />
      <EmailCard />
      <ShopifyCard />
      <Card className="gap-5 px-0 py-0">
        <CardHeader
          className="px-6 pt-6"
          title="Facebook pages (Facebook Login)"
          subtitle="For pages we can’t add to our Business Manager. Someone who manages the page signs in with Facebook once."
          action={
            <Button onClick={login.begin} loading={login.pending} disabled={isPending || !loginEnabled}>
              {!login.pending && <PlusIcon size={17} />}
              Connect a page
            </Button>
          }
        />

        {data && !loginEnabled && (
          <Alert tone="warning" className="mx-6">
            Facebook Login isn’t set up on the server yet: add <code>META_APP_ID</code> to the backend settings
            and restart.
          </Alert>
        )}

        {isPending ? (
          <PagesSkeleton />
        ) : isError ? (
          <EmptyState
            icon={AlertIcon}
            tone="rose"
            title="Couldn’t load integrations"
            description={error.message}
            action={<Button variant="secondary" onClick={() => refetch()}>Try again</Button>}
          />
        ) : data.pages.length === 0 ? (
          <EmptyState
            icon={MegaphoneIcon}
            title="No pages connected with Facebook Login"
            description="Connect a page when its owner can’t share it with our Business Manager, e.g. Serta India."
            className="pt-4"
          />
        ) : (
          <ul className="border-t border-line-soft">
            {data.pages.map((page) => (
              <ConnectedPage
                key={page.pageId}
                page={page}
                brands={brands}
                reconnect={login}
                onImport={setImporting}
                onDisconnect={setDisconnecting}
              />
            ))}
          </ul>
        )}
      </Card>

      {data && (
        <Card className="gap-2">
          <Eyebrow>Connected through our Business Manager</Eyebrow>
          <p className="text-[0.875rem] text-ink-2">
            {plural(data.systemUserPages.length, 'page')} use the CRM’s System User
            {systemBrands.length > 0 && <> ({systemBrands.join(', ')})</>}. They’re set in the server settings and
            aren’t affected by anything on this screen.
          </p>
          {loginEnabled && (
            <p className="text-xs text-muted">
              Facebook Login sends people back to <span className="font-mono">{data.login.redirectUrl}</span>; it must be
              listed in the Meta app’s Valid OAuth Redirect URIs.
            </p>
          )}
        </Card>
      )}

      {importing && <ImportDialog page={importing} onClose={() => setImporting(null)} />}
      <ConfirmDialog
        open={Boolean(disconnecting)}
        onClose={() => setDisconnecting(null)}
        title={`Disconnect ${disconnecting?.pageName ?? 'this page'}?`}
        confirmLabel="Disconnect"
        tone="danger"
        busy={disconnect.isPending}
        error={disconnect.error?.message}
        onConfirm={async () => {
          try {
            await disconnect.mutateAsync(disconnecting.pageId)
            toast.success('Page disconnected')
            setDisconnecting(null)
          } catch {
            // shown in the dialog
          }
        }}
      >
        The CRM forgets this page’s Facebook access. New leads from it wait in the queue and come in if you connect
        it again. Leads already in the CRM stay.
      </ConfirmDialog>
    </div>
  )
}
