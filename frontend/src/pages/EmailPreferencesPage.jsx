import { useState } from 'react'
import { useSearchParams } from 'react-router'
import { unsubscribeCustomerEmails } from '../api/service'
import { CheckCircleIcon } from '../components/icons'
import { Alert } from '../components/ui/Alert'
import { Button } from '../components/ui/Button'

/**
 * Public page behind "Stop these emails" in customer emails. A customer sees it, not staff: no
 * CRM name, no sign-in, and nothing about them beyond their first name once it's done.
 */
export function EmailPreferencesPage() {
  const [params] = useSearchParams()
  const token = params.get('token') ?? ''
  const [state, setState] = useState({ busy: false, done: null, problem: null })

  const stop = async () => {
    setState({ busy: true, done: null, problem: null })
    try {
      const result = await unsubscribeCustomerEmails(token)
      setState({ busy: false, done: result, problem: null })
    } catch (error) {
      setState({ busy: false, done: null, problem: error.status === 400 ? 'This link doesn’t work. It may have been copied only in part.' : 'Something went wrong. Please try again in a minute.' })
    }
  }

  return (
    <main className="flex min-h-dvh items-center justify-center bg-page px-4 py-10">
      <title>Email preferences · VFI Group</title>
      <div className="flex w-full max-w-md flex-col gap-5 rounded-card border border-line-soft bg-surface px-6 py-8 shadow-card sm:px-8">
        <p className="text-[0.9375rem] font-bold tracking-wide text-accent-ink">VFI Group</p>
        {state.done ? (
          <div className="flex flex-col gap-3">
            <span className="flex size-11 items-center justify-center rounded-full bg-mint text-mint-ink"><CheckCircleIcon size={22} /></span>
            <h1 className="text-xl font-bold">You won’t get these emails any more</h1>
            <p className="text-[0.9375rem] text-ink-2">
              {state.done.firstName ? `Thank you, ${state.done.firstName}. ` : ''}We’ve stopped emails about your service requests. You can still call our customer care whenever you need us.
            </p>
          </div>
        ) : !token ? (
          <div className="flex flex-col gap-2">
            <h1 className="text-xl font-bold">Email preferences</h1>
            <p className="text-[0.9375rem] text-ink-2">Open this page from the “Stop these emails” link in one of our emails.</p>
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            <h1 className="text-xl font-bold">Stop emails about your service requests?</h1>
            <p className="text-[0.9375rem] text-ink-2">We send these when you contact us about a product and when your request is closed.</p>
            {state.problem && <Alert>{state.problem}</Alert>}
            <Button onClick={stop} loading={state.busy} className="w-full sm:w-fit">Stop these emails</Button>
          </div>
        )}
      </div>
    </main>
  )
}
