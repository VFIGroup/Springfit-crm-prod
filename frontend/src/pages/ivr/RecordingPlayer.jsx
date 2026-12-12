import { PauseIcon, PlayIcon } from '../../components/icons'
import { Spinner } from '../../components/ui/Spinner'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'
import { seekRecording, toggleRecording, useRecording } from './recordingStore'

/** 83 -> "1:23" */
function clock(seconds) {
  const whole = Math.max(0, Math.floor(seconds || 0))
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`
}

const isStarted = (status) => status === 'playing' || status === 'paused'

function PlayToggle({ status, small = false, onClick }) {
  const playing = status === 'playing'
  const label = playing ? 'Pause the call recording' : 'Play the call recording'
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className={cn(
        'grid flex-none cursor-pointer place-items-center rounded-full transition-colors',
        small ? 'size-7' : 'size-9',
        playing ? 'bg-accent text-white' : 'bg-accent-tint text-accent-ink hover:bg-accent hover:text-white',
        focusRing,
      )}
    >
      {status === 'loading' ? (
        <Spinner size={small ? 13 : 15} />
      ) : playing ? (
        <PauseIcon size={small ? 13 : 15} />
      ) : (
        <PlayIcon size={small ? 13 : 15} />
      )}
    </button>
  )
}

/** Compact play button for a table row (doesn't open the row). */
export function RecordingButton({ leadId, callId }) {
  const player = useRecording(leadId, callId)
  return (
    // Clicks and keys here belong to the player, not the row (which opens the lead).
    <span
      className="inline-flex items-center gap-1.5"
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <PlayToggle small status={player.status} onClick={() => toggleRecording(leadId, callId)} />
      {isStarted(player.status) && (
        <span className="text-[0.71875rem] text-muted tabular-nums">{clock(player.time)}</span>
      )}
      {player.status === 'error' && (
        <span className="text-[0.71875rem] font-semibold text-rose-ink" title={player.error}>
          Can’t play
        </span>
      )}
    </span>
  )
}

/** Full player for the call history: play/pause, position bar and time. */
export function RecordingPlayer({ leadId, callId }) {
  const player = useRecording(leadId, callId)
  const started = isStarted(player.status)
  const duration = player.duration || 0
  return (
    <div className="flex items-center gap-3 rounded-xl bg-page px-2.5 py-2">
      <PlayToggle status={player.status} onClick={() => toggleRecording(leadId, callId)} />
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <div className="flex items-center justify-between gap-2 text-[0.75rem]">
          {player.status === 'error' ? (
            <span className="truncate font-semibold text-rose-ink">{player.error}</span>
          ) : (
            <span className="font-semibold text-ink-2">
              {player.status === 'loading' ? 'Getting the recording…' : 'Call recording'}
            </span>
          )}
          {started && (
            <span className="flex-none text-muted tabular-nums">
              {clock(player.time)} / {clock(duration)}
            </span>
          )}
        </div>
        <input
          type="range"
          min={0}
          max={duration || 1}
          step={0.1}
          value={started ? Math.min(player.time, duration || 1) : 0}
          disabled={!started || !duration}
          onChange={(event) => seekRecording(leadId, callId, Number(event.target.value))}
          aria-label="Position in the recording"
          className="h-1.5 w-full cursor-pointer accent-accent disabled:cursor-default disabled:opacity-50"
        />
      </div>
    </div>
  )
}
