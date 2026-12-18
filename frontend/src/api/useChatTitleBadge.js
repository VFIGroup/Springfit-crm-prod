import { useEffect } from 'react'
import { useChatUnread } from './chat'

const COUNT_PREFIX = /^\(\d+\+?\)\s*/

/**
 * Puts the unread message count in the browser tab's title, "(3) VFI CRM · Messages", so people
 * working in another tab notice. Pages set their own titles, so this follows every change.
 */
export function useChatTitleBadge() {
  const unread = useChatUnread().data?.messages ?? 0

  useEffect(() => {
    const label = unread > 99 ? '99+' : String(unread)
    function apply() {
      const base = document.title.replace(COUNT_PREFIX, '')
      const next = unread > 0 ? `(${label}) ${base}` : base
      if (document.title !== next) document.title = next
    }
    apply()
    const observer = new MutationObserver(apply)
    observer.observe(document.head, { childList: true, subtree: true, characterData: true })
    return () => {
      observer.disconnect()
      document.title = document.title.replace(COUNT_PREFIX, '')
    }
  }, [unread])
}
