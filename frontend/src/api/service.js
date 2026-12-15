import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../lib/api'
import { queryKeys } from './keys'

/**
 * Account management: customers, products, warranties (and later tickets, claims, approvals).
 * Every change refreshes everything under ['service'], because one change (a new warranty)
 * shows up on several pages (the customer, the warranty list, counts).
 */

const data = (res) => res.data

export function useServiceConfig() {
  return useQuery({
    queryKey: queryKeys.serviceConfig,
    queryFn: ({ signal }) => api.get('/service/config', { signal }).then(data),
    staleTime: 10 * 60_000,
  })
}

function useServiceMutation(mutationFn) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.service }),
  })
}

// ---- Customers ----

export function useCustomers(filters) {
  return useQuery({
    queryKey: queryKeys.customerList(filters),
    queryFn: ({ signal }) => api.get('/customers', { query: filters, signal }).then(data),
    placeholderData: keepPreviousData,
  })
}

export function useCustomer(id) {
  return useQuery({
    queryKey: queryKeys.customer(id),
    queryFn: ({ signal }) => api.get(`/customers/${id}`, { signal }).then(data),
    enabled: Boolean(id),
  })
}

export function useCustomerTimeline(id, { enabled = true } = {}) {
  return useQuery({
    queryKey: queryKeys.customerTimeline(id),
    queryFn: ({ signal }) => api.get(`/customers/${id}/timeline`, { signal }).then(data),
    enabled: Boolean(id) && enabled,
  })
}

export function useCustomerLeads(id, { enabled = true } = {}) {
  return useQuery({
    queryKey: queryKeys.customerLeads(id),
    queryFn: ({ signal }) => api.get(`/customers/${id}/leads`, { signal }).then((res) => res.data.leads),
    enabled: Boolean(id) && enabled,
  })
}

/** "Who is this?" for a typed phone number. Not cached: called when the number is complete. */
export function useCustomerOrders(id, { enabled = true } = {}) {
  return useQuery({
    queryKey: queryKeys.customerOrders(id),
    queryFn: ({ signal }) => api.get(`/customers/${id}/orders`, { signal }).then((res) => res.data.orders),
    enabled: Boolean(id) && enabled,
  })
}

export const lookupCustomer = (phone) => api.get('/customers/lookup', { query: { phone } }).then(data)

export const useCreateCustomer = () =>
  useServiceMutation((body) => api.post('/customers', body).then((res) => res.data.customer))
export const useUpdateCustomer = () =>
  useServiceMutation(({ id, ...changes }) => api.patch(`/customers/${id}`, changes).then((res) => res.data.customer))
export const useCustomerEmailPreference = () =>
  useServiceMutation(({ id, emailUpdates }) =>
    api.post(`/customers/${id}/email-preference`, { emailUpdates }).then((res) => res.data.customer),
  )

/** Revealed contacts are kept only in the component that asked, never in the shared cache. */
export function useRevealCustomer() {
  return useMutation({ mutationFn: (id) => api.post(`/customers/${id}/reveal`).then((res) => res.data.contact) })
}

export function useCustomerImports({ enabled = true } = {}) {
  return useQuery({
    queryKey: queryKeys.customerImports,
    queryFn: ({ signal }) => api.get('/customers/imports', { signal }).then((res) => res.data.imports),
    enabled,
  })
}

/** One chunk of a customer import (check or apply). Refreshing happens once, at the end. */
export const importCustomerChunk = (body) => api.post('/customers/import', body).then(data)

// ---- Products ----

export function useProducts(filters, { enabled = true } = {}) {
  return useQuery({
    queryKey: queryKeys.productList(filters),
    queryFn: ({ signal }) => api.get('/products', { query: filters, signal }).then(data),
    placeholderData: keepPreviousData,
    staleTime: 60_000,
    enabled,
  })
}

/** One product with its sizes (MRP and price of each, from the online store). */
export function useProduct(id, { enabled = true } = {}) {
  return useQuery({
    queryKey: queryKeys.product(id),
    queryFn: ({ signal }) => api.get(`/products/${id}`, { signal }).then((res) => res.data.product),
    enabled: Boolean(id) && enabled,
  })
}

export const useCreateProduct = () =>
  useServiceMutation((body) => api.post('/products', body).then((res) => res.data.product))
export const useUpdateProduct = () =>
  useServiceMutation(({ id, ...changes }) => api.patch(`/products/${id}`, changes).then((res) => res.data.product))
export const useImportProducts = () => useServiceMutation((body) => api.post('/products/import', body).then(data))

// ---- Online store orders (Shopify): item codes waiting for a product ----

export function useShopifySkus(filters, { enabled = true } = {}) {
  return useQuery({
    queryKey: queryKeys.shopifySkus(filters),
    queryFn: ({ signal }) => api.get('/shopify/skus', { query: filters, signal }).then(data),
    placeholderData: keepPreviousData,
    enabled,
  })
}

export const useUpdateShopifySku = () =>
  useServiceMutation(({ id, ...body }) => api.patch(`/shopify/skus/${id}`, body).then(data))
export const useCreateProductForSku = () =>
  useServiceMutation(({ id, ...body }) => api.post(`/shopify/skus/${id}/product`, body).then(data))

/** Item codes grouped by product. Refreshes every few seconds while orders are being updated. */
export function useShopifyGroups(filters, { enabled = true } = {}) {
  return useQuery({
    queryKey: queryKeys.shopifyGroups(filters),
    queryFn: ({ signal }) => api.get('/shopify/groups', { query: filters, signal }).then(data),
    placeholderData: keepPreviousData,
    refetchInterval: (query) => (query.state.data?.applying > 0 ? 4000 : false),
    enabled,
  })
}

export const useResolveShopifyGroups = () =>
  useServiceMutation((body) => api.post('/shopify/groups/resolve', body).then(data))

export function useOrdersWithoutCustomer({ enabled = true } = {}) {
  return useQuery({
    queryKey: queryKeys.shopifyNoCustomer,
    queryFn: ({ signal }) => api.get('/shopify/orders/no-customer', { signal }).then((res) => res.data.orders),
    enabled,
  })
}

export const useAttachOrderCustomer = () =>
  useServiceMutation(({ id, customerId }) => api.post(`/shopify/orders/${id}/customer`, { customerId }).then(data))

// ---- Warranties ----

export function useWarranties(filters, { enabled = true } = {}) {
  return useQuery({
    queryKey: queryKeys.warrantyList(filters),
    queryFn: ({ signal }) => api.get('/warranties', { query: filters, signal }).then(data),
    placeholderData: keepPreviousData,
    enabled,
  })
}

export function useWarranty(id) {
  return useQuery({
    queryKey: queryKeys.warranty(id),
    queryFn: ({ signal }) => api.get(`/warranties/${id}`, { signal }).then((res) => res.data.warranty),
    enabled: Boolean(id),
  })
}

export const checkSerial = (query) => api.get('/warranties/check', { query }).then(data)

export const useRegisterWarranty = () =>
  useServiceMutation((body) => api.post('/warranties', body).then((res) => res.data.warranty))
export const useUpdateWarranty = () =>
  useServiceMutation(({ id, ...changes }) => api.patch(`/warranties/${id}`, changes).then((res) => res.data.warranty))
export const useWarrantyAction = () =>
  useServiceMutation(({ id, action, body }) => api.post(`/warranties/${id}/${action}`, body).then((res) => res.data.warranty))

// ---- Shops and files ----

export function useServiceShops(q, { enabled = true } = {}) {
  return useQuery({
    queryKey: queryKeys.serviceShops(q),
    queryFn: ({ signal }) => api.get('/service/dealers', { query: { q }, signal }).then((res) => res.data.dealers),
    placeholderData: keepPreviousData,
    staleTime: 60_000,
    enabled,
  })
}

/** Uploads a photo or PDF (a Blob) and returns { id, kind, name, bytes, mime }. */
export const uploadServiceFile = (blob, { kind = 'photo', name } = {}) =>
  api.post('/service/files', blob, { query: { kind, name } }).then((res) => res.data.file)

/** A short-lived link to open a service file. */
export const serviceFileLink = (id) => api.get(`/service/files/${id}`).then((res) => res.data.file)

// ---- Tickets ----

export function useTickets(filters, { enabled = true } = {}) {
  return useQuery({
    queryKey: queryKeys.ticketList(filters),
    queryFn: ({ signal }) => api.get('/tickets', { query: filters, signal }).then(data),
    placeholderData: keepPreviousData,
    enabled,
  })
}

/** { ticket (with actions), customer, events, files, otherOpen, reopenWindowDays } */
export function useTicket(id) {
  return useQuery({
    queryKey: queryKeys.ticket(id),
    queryFn: ({ signal }) => api.get(`/tickets/${id}`, { signal }).then(data),
    enabled: Boolean(id),
  })
}

/** Menu badges: { tickets: { mine, queue, overdue } }. Refreshed every minute while open. */
export function useServiceCounts({ enabled = true } = {}) {
  return useQuery({
    queryKey: queryKeys.serviceCounts,
    queryFn: ({ signal }) => api.get('/service/counts', { signal }).then(data),
    refetchInterval: 60_000,
    staleTime: 30_000,
    enabled,
  })
}

export function useServicePeople({ enabled = true } = {}) {
  return useQuery({
    queryKey: queryKeys.servicePeople,
    queryFn: ({ signal }) => api.get('/service/people', { signal }).then((res) => res.data.people),
    staleTime: 60_000,
    enabled,
  })
}

export const useCreateTicket = () => useServiceMutation((body) => api.post('/tickets', body).then(data))
export const useUpdateTicket = () =>
  useServiceMutation(({ id, ...changes }) => api.patch(`/tickets/${id}`, changes).then(data))
/** take, assign, notes, wait, resume, close, reopen, attachments. Resolves to the fresh ticket page data. */
export const useTicketAction = () =>
  useServiceMutation(({ id, action, body = {} }) => api.post(`/tickets/${id}/${action}`, body).then(data))

/** Field executives a service manager can send to a customer: [{ id, name, team, openTicketVisits }]. */
export function useServiceFieldPeople({ enabled = true } = {}) {
  return useQuery({
    queryKey: queryKeys.serviceFieldPeople,
    queryFn: ({ signal }) => api.get('/service/field-people', { signal }).then((res) => res.data.people),
    staleTime: 60_000,
    enabled,
  })
}

/** The ticket's inspection visit: send ({assignedTo, plannedDate, note}), change, or cancel ({reason}). */
export const useTicketVisitAction = () =>
  useServiceMutation(({ id, action, body = {} }) =>
    (action === 'change'
      ? api.patch(`/tickets/${id}/visit`, body)
      : api.post(`/tickets/${id}/visit${action === 'cancel' ? '/cancel' : ''}`, body)
    ).then(data),
  )

// ---- Service settings ----

export function useServiceSettings({ enabled = true } = {}) {
  return useQuery({
    queryKey: queryKeys.serviceSettings,
    queryFn: ({ signal }) => api.get('/service/settings', { signal }).then((res) => res.data.settings),
    enabled,
  })
}

export const useSaveServiceSettings = () =>
  useServiceMutation((changes) => api.patch('/service/settings', changes).then((res) => res.data.settings))

/** The public unsubscribe page (no sign-in): turns a customer's service emails off. */
export const unsubscribeCustomerEmails = (token) =>
  api.post('/customer-emails/unsubscribe', { token }).then(data)
