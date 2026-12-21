import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../lib/api'
import { queryKeys } from './keys'

/**
 * Developer → Integrations (integration.manage).
 * The API never sends access tokens to the browser: only page names, ids and statuses.
 */

/**
 * Connected Facebook pages and their health. Refreshes every minute (and while an import
 * runs, every few seconds) so the admin banner notices problems without a reload.
 */
export function useMetaIntegration({ enabled = true } = {}) {
  return useQuery({
    queryKey: queryKeys.metaIntegration,
    queryFn: ({ signal }) => api.get('/integrations/meta', { signal }).then((res) => res.data),
    enabled,
    refetchInterval: (query) =>
      query.state.data?.pages?.some((page) => page.lastImport?.status === 'running') ? 4000 : 60_000,
  })
}

/** Shopify stores: brand, connected or not, last order and last catch-up. No secrets. */
export function useShopifyIntegration({ enabled = true } = {}) {
  return useQuery({
    queryKey: queryKeys.shopifyIntegration,
    queryFn: ({ signal }) => api.get('/integrations/shopify', { signal }).then((res) => res.data),
    enabled,
    refetchInterval: 60_000,
  })
}

/** Starts Facebook Login: resolves with the URL to send the browser to. */
export function useStartMetaLogin() {
  return useMutation({
    mutationFn: () => api.post('/integrations/meta/login').then((res) => res.data.url),
  })
}

/** Facebook sent the admin back: swaps the code (server side) for the list of their pages. */
export function useFinishMetaLogin() {
  return useMutation({
    mutationFn: ({ code, state }) =>
      api.post('/integrations/meta/login/callback', { code, state }).then((res) => res.data.session),
  })
}

/** A finished sign-in's pages, e.g. after reloading the "choose pages" screen. */
export function useMetaLoginSession(id) {
  return useQuery({
    queryKey: queryKeys.metaLoginSession(id),
    queryFn: ({ signal }) => api.get(`/integrations/meta/login/${id}`, { signal }).then((res) => res.data.session),
    enabled: Boolean(id),
    retry: false,
  })
}

function useMetaMutation(mutationFn) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn,
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.metaIntegration }),
  })
}

export const useConnectMetaPages = () =>
  useMetaMutation(({ sessionId, pages }) =>
    api.post('/integrations/meta/pages', { sessionId, pages }).then((res) => res.data.pages),
  )

export const useCheckMetaPage = () =>
  useMetaMutation((pageId) => api.post(`/integrations/meta/pages/${pageId}/check`).then((res) => res.data.page))

export const useImportMetaPage = () =>
  useMetaMutation(({ pageId, since }) =>
    api.post(`/integrations/meta/pages/${pageId}/import`, since ? { since } : {}).then((res) => res.data.page),
  )

export const useDisconnectMetaPage = () =>
  useMetaMutation((pageId) => api.delete(`/integrations/meta/pages/${pageId}`))

/** Account emails (AWS SES): whether sending is set up, the service and the From address. */
export function useEmailIntegration({ enabled = true } = {}) {
  return useQuery({
    queryKey: queryKeys.emailIntegration,
    // { email: { enabled, provider, from }, security: { passwordChangeCode } }
    queryFn: ({ signal }) => api.get('/integrations/email', { signal }).then((res) => res.data),
    enabled,
  })
}

/** Sends a test email to the signed-in admin. Resolves to the address it went to. */
export function useSendTestEmail() {
  return useMutation({
    mutationFn: () => api.post('/integrations/email/test').then((res) => res.data.to),
  })
}

/** Turns the emailed code for password changes on or off. */
export function useUpdateEmailSecurity() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (changes) => api.patch('/integrations/email/security', changes),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.emailIntegration })
      queryClient.invalidateQueries({ queryKey: queryKeys.authOptions })
    },
  })
}
