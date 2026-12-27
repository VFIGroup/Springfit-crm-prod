import { useState } from 'react'
import { useShoppingSetup } from '../../../api/automations'
import { Alert } from '../../../components/ui/Alert'
import { Button } from '../../../components/ui/Button'
import { Card, CardHeader } from '../../../components/ui/Card'
import { CopyButton } from '../../../components/ui/CopyButton'
import { Dialog } from '../../../components/ui/Dialog'
import { Pill } from '../../../components/ui/Pill'
import { Skeleton } from '../../../components/ui/Skeleton'
import { cn } from '../../../lib/cn'
import { focusRing } from '../../../lib/styles'
import { formatDateTime } from './automationFormat'

/** One feed of a brand: set up or not, and when something last arrived. */
function Feed({ label, on, lastAt, offText, waitingText }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="flex flex-wrap items-center gap-2 text-[0.8125rem] font-semibold text-ink-2">
        {label}
        <Pill tone={!on ? 'neutral' : lastAt ? 'mint' : 'sun'} size="sm">{!on ? 'Not set up' : lastAt ? 'Arriving' : 'Nothing yet'}</Pill>
      </dt>
      <dd className="text-[0.75rem] text-muted">{!on ? offText : lastAt ? `Last one ${formatDateTime(lastAt)}` : waitingText}</dd>
    </div>
  )
}

function WebsiteCodeDialog({ brand, onClose }) {
  return (
    <Dialog
      open
      onClose={onClose}
      size="lg"
      title={`Website code for ${brand.label}`}
      description="For whoever runs the Shopify store. It sends which products and an id the CRM can match, never contact details, and nothing for visitors the CRM can’t know."
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Close</Button>
          <CopyButton text={brand.pixelCode} label="Copy the code" size="md" variant="primary" />
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <ol className="flex list-decimal flex-col gap-1.5 pl-5 text-[0.84375rem] text-ink-2">
          <li>In the {brand.label} Shopify admin, open Settings → Customer events and press “Add custom pixel”. Name it “VFI CRM”.</li>
          <li>Under “Customer privacy”, keep the permission “Required” and choose only marketing. For “Data sale”, follow your privacy policy: this code sends to this CRM and nowhere else.</li>
          <li>Replace everything in the code box with this code, press Save, then “Connect pixel”.</li>
          <li>On the website, accept the cookies, enter a test phone number at the checkout, then look at a product. “Website events” here should say “Arriving”.</li>
        </ol>
        <p className="text-[0.78125rem] text-muted">To stop it, press Disconnect on the same Shopify page.</p>
        <pre tabIndex={0} aria-label="Website code" className={cn('max-h-80 overflow-auto rounded-control border border-line bg-page p-3 font-mono text-[0.71875rem] leading-relaxed text-ink-2 scrollbar-thin', focusRing)}>{brand.pixelCode}</pre>
      </div>
    </Dialog>
  )
}

/** Whether each brand's checkouts and website events reach the CRM: what shopping reminders need. */
export function ShoppingSetup() {
  const setup = useShoppingSetup()
  const [codeFor, setCodeFor] = useState(null)
  if (setup.data?.length === 0) return null
  return (
    <Card className="gap-4">
      <CardHeader
        title="Shopping reminders"
        subtitle="Checkout, cart and browsing reminders need these from each brand’s store. Only shoppers who gave a phone number at a checkout or are signed in can be known, and only those who agreed to WhatsApp marketing get a message."
      />
      {setup.isError ? (
        <Alert>{setup.error.message}</Alert>
      ) : !setup.data ? (
        <Skeleton className="h-32 rounded-control" />
      ) : (
        <ul aria-label="Shopping reminders by brand" className="flex flex-col divide-y divide-line-soft rounded-control border border-line">
          {setup.data.map((brand) => (
            <li key={brand.brand} className="flex flex-col gap-3 px-3.5 py-3 md:flex-row md:items-center md:gap-5">
              <div className="flex min-w-0 flex-col md:w-44">
                <span className="text-[0.84375rem] font-semibold text-ink">{brand.label}</span>
                <span className="truncate text-[0.75rem] text-muted">{brand.site ?? 'No website known'}</span>
              </div>
              <dl className="grid min-w-0 flex-1 gap-3 sm:grid-cols-2">
                <Feed label="Checkouts" on={brand.checkouts} lastAt={brand.lastCheckoutAt} offText="Needed for abandoned checkouts" waitingText="Switched on, waiting for the first one" />
                <Feed label="Website events" on={brand.website} lastAt={brand.lastEventAt} offText="Needed for cart and browsing reminders" waitingText="The code may not be on the website yet" />
              </dl>
              <div className={cn('md:w-32 md:text-right', !brand.pixelCode && 'max-md:hidden')}>
                {brand.pixelCode && (
                  <Button variant="secondary" size="sm" onClick={() => setCodeFor(brand)}>
                    Website code<span className="sr-only"> for {brand.label}</span>
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {codeFor && <WebsiteCodeDialog brand={codeFor} onClose={() => setCodeFor(null)} />}
    </Card>
  )
}
