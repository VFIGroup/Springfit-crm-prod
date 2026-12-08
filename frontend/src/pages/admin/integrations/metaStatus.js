/** How a connected Facebook page's status is shown, and what the admin should do about it. */
export const META_PAGE_STATUS = {
  active: {
    label: 'Receiving leads',
    tone: 'mint',
  },
  needs_reconnect: {
    label: 'Needs reconnect',
    tone: 'rose',
    headline: 'The Facebook sign-in is no longer valid',
    action:
      'Someone who manages this page signs in again with “Reconnect”. Leads that arrive meanwhile wait and come in automatically afterwards.',
  },
  leads_access_blocked: {
    label: 'Leads access blocked',
    tone: 'sun',
    headline: 'Meta won’t hand out this page’s leads',
    action:
      'The sign-in works, but the page owner’s Leads Access settings (Business Settings → Integrations → Leads access) don’t allow the VFI CRM app. Ask the page owner to allow it, then click “Check now”. Waiting leads come in automatically.',
  },
}

export const statusInfo = (status) => META_PAGE_STATUS[status] ?? META_PAGE_STATUS.active

/** "Meta error 200: (#200) …" */
export function problemLine(problem) {
  if (!problem) return null
  const code = problem.graphCode ? `Meta error ${problem.graphCode}${problem.graphSubcode ? `/${problem.graphSubcode}` : ''}` : null
  return [code, problem.message].filter(Boolean).join(': ')
}

/** Brand guessed from a page name, to pre-fill the brand picker. */
export function guessBrand(pageName = '', brands = []) {
  const name = pageName.toLowerCase()
  const match = brands.find(
    (brand) => name.includes(brand.key) || name.includes(brand.label.toLowerCase().split(' ')[0]),
  )
  return match?.key ?? ''
}
