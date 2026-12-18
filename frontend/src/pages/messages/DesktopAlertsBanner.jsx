import { useState } from 'react'
import { askDesktopPermission, dismissDesktopOffer, shouldOfferDesktopAlerts } from '../../lib/desktopNotify'
import { BellIcon, CloseIcon } from '../../components/icons'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'

/** Offered once at the top of the chat list: alerts when a message arrives and this tab is in the background. */
export function DesktopAlertsBanner() {
  const [show, setShow] = useState(shouldOfferDesktopAlerts)
  if (!show) return null
  const close = () => {
    dismissDesktopOffer()
    setShow(false)
  }
  return (
    <div className="mx-3 mb-2 flex items-start gap-3 rounded-xl bg-accent-tint px-3 py-2.5 text-accent-ink">
      <BellIcon size={18} className="mt-0.5 flex-none" />
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <p className="text-[0.8125rem] font-semibold">Get an alert when a message arrives while you are in another tab?</p>
        <div className="flex gap-3 text-[0.78125rem] font-bold">
          <button
            type="button"
            onClick={async () => {
              await askDesktopPermission()
              setShow(false)
            }}
            className={cn('cursor-pointer underline underline-offset-2', focusRing)}
          >
            Turn on alerts
          </button>
          <button type="button" onClick={close} className={cn('cursor-pointer opacity-80 hover:opacity-100', focusRing)}>
            Not now
          </button>
        </div>
      </div>
      <button type="button" onClick={close} aria-label="Dismiss" className={cn('flex size-6 flex-none cursor-pointer items-center justify-center rounded-full hover:bg-surface', focusRing)}>
        <CloseIcon size={14} />
      </button>
    </div>
  )
}
