import { useState } from 'react'
import { useOrbiStatus } from '../../api/orbi'
import { useAuth } from '../../auth/useAuth'
import { useConfirm } from '../confirm/useConfirm'
import { useToast } from '../toast/useToast'
import { Switch } from '../ui/Switch'
import { MicIcon } from './OrbiIcons'
import { canRecognizeSpeech } from './useSpeech'
import { setWakeOn, useWakeOn } from './wakeStore'

/** Asks for the microphone now (from the click), so the browser's question comes at a sensible moment. */
async function allowMicrophone() {
  if (!navigator.mediaDevices?.getUserMedia) return true
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    for (const track of stream.getTracks()) track.stop()
    return true
  } catch {
    return false
  }
}

/**
 * The Account window's "Hey Orbi" switch. On: this browser listens for "Hey Orbi …" while a CRM tab
 * is visible (OrbiLauncher → OrbiPanel → useWakePhrase). Hidden when Orbi isn't available to them.
 */
export function OrbiWakeSetting() {
  const { user } = useAuth()
  const status = useOrbiStatus()
  const confirm = useConfirm()
  const toast = useToast()
  const on = useWakeOn(user.id)
  const [checking, setChecking] = useState(false)

  if (!status.data?.available) return null

  async function change(next) {
    if (!next) {
      setWakeOn(user.id, false)
      toast.success('Hey Orbi is off')
      return
    }
    const ok = await confirm({
      title: 'Turn on “Hey Orbi”?',
      body:
        'While a CRM tab is open on your screen, this browser listens for “Hey Orbi”, then asks Orbi what you say next. ' +
        'Your browser’s speech service (Google’s, in Chrome) hears the room while it’s on; no audio reaches the CRM. ' +
        'It stays on on this computer until you switch it off here or sign out.',
      confirmLabel: 'Turn on',
    })
    if (!ok) return
    setChecking(true)
    const allowed = await allowMicrophone()
    setChecking(false)
    if (!allowed) {
      toast.error('Microphone blocked', 'Allow the microphone for this site in your browser, then try again.')
      return
    }
    setWakeOn(user.id, true)
    toast.success('Hey Orbi is on', 'Close this window and say “Hey Orbi, show my leads for today”.')
  }

  return (
    <div className="flex items-center gap-3.5 rounded-2xl border border-line px-4 py-3.5">
      <span className="flex size-9 flex-none items-center justify-center rounded-xl bg-accent-tint text-accent-ink">
        <MicIcon size={17} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-sm font-semibold">Hey Orbi</span>
        <span className="text-xs text-muted">
          {canRecognizeSpeech
            ? 'Say “Hey Orbi” and your question, hands-free, while the CRM is open. English or Hindi (pick in Orbi under Voice).'
            : 'Your browser can’t listen. Use Chrome, Edge or Safari for Hey Orbi.'}
        </span>
      </span>
      <Switch
        checked={on && canRecognizeSpeech}
        onChange={change}
        disabled={!canRecognizeSpeech || checking}
        label="Hey Orbi"
      />
    </div>
  )
}
