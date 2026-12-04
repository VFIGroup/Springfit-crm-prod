import { useEffect, useState } from 'react'
import { CheckIcon, CopyIcon } from '../icons'
import { Button } from './Button'

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    // Clipboard API blocked (e.g. not a secure context): fall back to a hidden textarea.
    const textarea = document.createElement('textarea')
    textarea.value = text
    textarea.setAttribute('readonly', '')
    textarea.style.position = 'fixed'
    textarea.style.opacity = '0'
    document.body.appendChild(textarea)
    textarea.select()
    const copied = document.execCommand('copy')
    textarea.remove()
    return copied
  }
}

/** Copies `text` and confirms with a tick for 2 seconds. */
export function CopyButton({ text, label = 'Copy', copiedLabel = 'Copied', variant = 'secondary', size = 'sm', className }) {
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (!copied) return undefined
    const timer = setTimeout(() => setCopied(false), 2000)
    return () => clearTimeout(timer)
  }, [copied])

  return (
    <Button
      variant={variant}
      size={size}
      className={className}
      onClick={async () => setCopied(await copyText(text))}
    >
      {copied ? <CheckIcon size={16} className="text-mint-ink" /> : <CopyIcon size={16} />}
      <span aria-live="polite">{copied ? copiedLabel : label}</span>
    </Button>
  )
}
