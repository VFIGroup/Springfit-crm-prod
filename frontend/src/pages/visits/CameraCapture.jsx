import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { CameraIcon, CloseIcon, RefreshIcon } from '../../components/icons'
import { Button } from '../../components/ui/Button'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'

const MAX_SIDE = 1280
const MAX_BYTES = 850 * 1024 // stays under the server's 1 MB upload limit

const CAMERA_ERRORS = {
  NotAllowedError: 'Camera is blocked. Allow the camera for this site in your browser settings, then try again.',
  NotFoundError: 'No camera found on this device.',
  NotReadableError: 'The camera is busy in another app. Close it and try again.',
  OverconstrainedError: 'This camera can’t be used. Try again.',
  SecurityError: 'The camera only works on the secure (https) site.',
}

function toBlob(canvas, quality) {
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality))
}

/** Draws the frame (scaled down) with a time and place stamp in the corner, as proof. */
async function capture(video, stamp) {
  const scale = Math.min(1, MAX_SIDE / Math.max(video.videoWidth, video.videoHeight))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(video.videoWidth * scale)
  canvas.height = Math.round(video.videoHeight * scale)
  const ctx = canvas.getContext('2d')
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height)

  const lines = [stamp, new Date().toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' })].filter(Boolean)
  const size = Math.max(14, Math.round(canvas.width / 45))
  ctx.font = `600 ${size}px system-ui, sans-serif`
  const pad = Math.round(size * 0.6)
  const width = Math.max(...lines.map((line) => ctx.measureText(line).width)) + pad * 2
  const height = lines.length * size * 1.35 + pad
  ctx.fillStyle = 'rgba(0, 0, 0, 0.55)'
  ctx.fillRect(pad, canvas.height - height - pad, width, height)
  ctx.fillStyle = 'white'
  lines.forEach((line, index) => ctx.fillText(line, pad * 2, canvas.height - height - pad + size * 1.2 * (index + 1)))

  let blob = await toBlob(canvas, 0.72)
  if (blob && blob.size > MAX_BYTES) blob = await toBlob(canvas, 0.5)
  return blob
}

/**
 * Full-screen camera for check-ins: only a live photo (no gallery), stamped with the shop and
 * time. Calls onCapture(blob) once the person taps "Use photo".
 */
// The camera screen is always black, so the shutter stays white in every theme.
const SHUTTER = 'bg-white' // theme-ok

export function CameraCapture({ open, ...props }) {
  // Mounted only while open, so every opening starts fresh.
  return open ? <CameraScreen {...props} /> : null
}

function CameraScreen({ title = 'Photo at the shop', stamp, onCapture, onClose, busy = false }) {
  const videoRef = useRef(null)
  const [error, setError] = useState(null)
  const [ready, setReady] = useState(false)
  const [shot, setShot] = useState(null) // { blob, url }
  const [facing, setFacing] = useState('environment')

  const supported = Boolean(navigator.mediaDevices?.getUserMedia)
  const problem = supported ? error : 'This browser can’t open the camera. Use Chrome on your phone.'

  useEffect(() => {
    if (shot || !supported) return undefined
    let stream
    let cancelled = false
    navigator.mediaDevices
      .getUserMedia({ video: { facingMode: { ideal: facing }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false })
      .then((media) => {
        if (cancelled) {
          media.getTracks().forEach((track) => track.stop())
          return
        }
        stream = media
        const video = videoRef.current
        video.srcObject = media
        video.onloadedmetadata = () => {
          video.play().catch(() => {})
          setReady(true)
        }
      })
      .catch((failure) => setError(CAMERA_ERRORS[failure?.name] ?? 'Could not open the camera. Try again.'))
    return () => {
      cancelled = true
      stream?.getTracks().forEach((track) => track.stop())
    }
  }, [shot, facing, supported])

  useEffect(() => () => shot && URL.revokeObjectURL(shot.url), [shot])

  useEffect(() => {
    const onKey = (event) => event.key === 'Escape' && !busy && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, onClose])

  const takePhoto = async () => {
    const blob = await capture(videoRef.current, stamp)
    if (blob) setShot({ blob, url: URL.createObjectURL(blob) })
  }

  const roundButton = cn(
    'flex size-12 cursor-pointer items-center justify-center rounded-full bg-black/45 text-white backdrop-blur transition-colors hover:bg-black/60 disabled:opacity-40',
    focusRing,
  )

  return createPortal(
    <div role="dialog" aria-modal="true" aria-label={title} className="fixed inset-0 z-[60] flex flex-col bg-black text-white">
      <div className="absolute inset-x-0 top-0 z-10 flex items-center justify-between gap-3 p-4">
        <button type="button" onClick={onClose} disabled={busy} aria-label="Close camera" className={roundButton}>
          <CloseIcon />
        </button>
        <span className="rounded-full bg-black/45 px-3.5 py-1.5 text-sm font-semibold backdrop-blur">{title}</span>
        {!shot ? (
          <button
            type="button"
            aria-label="Switch camera"
            onClick={() => {
              setReady(false)
              setError(null)
              setFacing((current) => (current === 'environment' ? 'user' : 'environment'))
            }}
            className={roundButton}
          >
            <RefreshIcon />
          </button>
        ) : (
          <span className="size-12" />
        )}
      </div>

      <div className="relative flex min-h-0 flex-1 items-center justify-center">
        {shot ? (
          <img src={shot.url} alt="Your photo" className="max-h-full max-w-full object-contain" />
        ) : (
          <video ref={videoRef} playsInline muted className="h-full w-full object-cover" />
        )}
        {!shot && !ready && !problem && <p className="absolute text-sm text-white/70">Opening the camera…</p>}
        {problem && (
          <div className="absolute inset-x-6 flex flex-col items-center gap-4 text-center">
            <CameraIcon size={40} />
            <p className="text-base leading-relaxed">{problem}</p>
            <Button variant="secondary" onClick={onClose}>Close</Button>
          </div>
        )}
      </div>

      <div className="flex items-center justify-center gap-4 px-6 pt-5 pb-[max(1.5rem,env(safe-area-inset-bottom))]">
        {shot ? (
          <>
            <Button variant="secondary" size="lg" disabled={busy} onClick={() => {
                setReady(false)
                setShot(null)
              }}
              className="flex-1"
            >
              Retake
            </Button>
            <Button size="lg" loading={busy} onClick={() => onCapture(shot.blob)} className="flex-1">
              Use photo
            </Button>
          </>
        ) : (
          <button
            type="button"
            onClick={takePhoto}
            disabled={!ready}
            aria-label="Take photo"
            className={cn(
              'flex size-20 cursor-pointer items-center justify-center rounded-full border-4 border-white/90 transition-transform active:scale-95 disabled:opacity-40',
              focusRing,
            )}
          >
            <span className={cn('size-15 rounded-full', SHUTTER)} />
          </button>
        )}
      </div>
    </div>,
    document.body,
  )
}
