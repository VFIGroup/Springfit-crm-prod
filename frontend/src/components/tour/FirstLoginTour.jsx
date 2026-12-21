import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router'
import { useFinishTour } from '../../api/help'
import { useOrbiStatus } from '../../api/orbi'
import { useAuth } from '../../auth/useAuth'
import { cn } from '../../lib/cn'
import { Button } from '../ui/Button'
import { Dialog } from '../ui/Dialog'
import { onOpenTour } from './tourEvents'
import { tourStepsFor } from './tourSteps'

/**
 * Four quick tips, shown once after someone's first sign-in (until they finish or skip it,
 * saved on their account so it doesn't come back on another device). Help → "Take the tour" opens
 * it again. Mounted once in AppLayout.
 */
export function FirstLoginTour() {
  const { user, can, patchUser } = useAuth()
  const orbi = useOrbiStatus()
  const finish = useFinishTour()
  const navigate = useNavigate()
  const [reopened, setReopened] = useState(false)
  const [closed, setClosed] = useState(false)
  const [step, setStep] = useState(0)

  useEffect(
    () =>
      onOpenTour(() => {
        setStep(0)
        setClosed(false)
        setReopened(true)
      }),
    [],
  )

  // Wait for Orbi's status so the steps don't change under them.
  const firstTime = Boolean(user) && !user.tourDoneAt && !user.mustChangePassword
  const open = !closed && (reopened || firstTime) && !orbi.isPending
  if (!open) return null

  const steps = tourStepsFor({ can, orbiAvailable: Boolean(orbi.data?.available) })
  const current = steps[Math.min(step, steps.length - 1)]
  const last = step >= steps.length - 1
  const Icon = current.icon

  function close() {
    setClosed(true)
    setReopened(false)
    if (!user.tourDoneAt) {
      const now = new Date().toISOString()
      patchUser({ tourDoneAt: now })
      // If saving fails it simply shows again next time; nothing to tell them.
      finish.mutate()
    }
  }

  function go(path) {
    close()
    navigate(path)
  }

  return (
    <Dialog
      open
      onClose={close}
      size="sm"
      title={step === 0 && !reopened ? 'Welcome to the CRM' : 'A quick tour'}
      description={`Tip ${step + 1} of ${steps.length}`}
      footer={
        <div className="flex w-full items-center justify-between gap-3">
          <Button variant="ghost" size="sm" onClick={close}>
            {last ? 'Close' : 'Skip the tour'}
          </Button>
          <div className="flex items-center gap-2">
            {step > 0 && (
              <Button variant="secondary" size="sm" onClick={() => setStep((value) => value - 1)}>
                Back
              </Button>
            )}
            {last ? (
              <Button size="sm" onClick={close} data-autofocus>
                Done
              </Button>
            ) : (
              <Button size="sm" onClick={() => setStep((value) => value + 1)} data-autofocus>
                Next
              </Button>
            )}
          </div>
        </div>
      }
    >
      <div className="flex flex-col gap-4 px-6 py-5">
        <div className="flex items-start gap-3.5">
          <span className="flex size-11 flex-none items-center justify-center rounded-2xl bg-accent-tint text-accent-ink">
            <Icon size={22} />
          </span>
          <div className="flex min-w-0 flex-col gap-1.5">
            <h3 className="text-[1.0625rem] font-bold text-ink">{current.title}</h3>
            <p className="text-[0.875rem] leading-relaxed text-ink-2">{current.body}</p>
            {current.path && (
              <Button variant="ghost" size="sm" className="-ml-2 w-fit text-accent-ink" onClick={() => go(current.path)}>
                {current.linkLabel} →
              </Button>
            )}
          </div>
        </div>
        <div className="flex justify-center gap-1.5" aria-hidden="true">
          {steps.map((item, index) => (
            <span
              key={item.key}
              className={cn('h-1.5 rounded-full transition-all', index === step ? 'w-5 bg-accent' : 'w-1.5 bg-line')}
            />
          ))}
        </div>
      </div>
    </Dialog>
  )
}
