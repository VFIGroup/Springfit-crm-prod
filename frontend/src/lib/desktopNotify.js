/** Desktop alerts for new staff messages, shown only when the tab is in the background. */

const ASKED_KEY = 'vfi-chat-desktop-asked'

export const desktopAlertsSupported = () => typeof Notification !== 'undefined'
export const desktopAlertsGranted = () => desktopAlertsSupported() && Notification.permission === 'granted'

/** Whether to offer the "turn on alerts" banner: not asked yet, and the browser would still ask. */
export function shouldOfferDesktopAlerts() {
  if (!desktopAlertsSupported() || Notification.permission !== 'default') return false
  try {
    return !localStorage.getItem(ASKED_KEY)
  } catch {
    return false
  }
}

export function dismissDesktopOffer() {
  try {
    localStorage.setItem(ASKED_KEY, '1')
  } catch {
    // storage blocked: the offer may come back next visit
  }
}

export async function askDesktopPermission() {
  dismissDesktopOffer()
  if (!desktopAlertsSupported()) return 'denied'
  return Notification.requestPermission()
}

/** Shows an alert if allowed and the person is not looking at this tab. `onClick` runs when it is clicked. */
export function notifyDesktop({ title, body, tag, onClick }) {
  if (!desktopAlertsGranted() || document.visibilityState === 'visible') return
  try {
    const alert = new Notification(title, { body, tag, icon: '/favicon.ico' })
    alert.onclick = () => {
      window.focus()
      onClick?.()
      alert.close()
    }
  } catch {
    // some browsers only allow alerts from a service worker: skip quietly
  }
}
