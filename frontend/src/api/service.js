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

export const useCreateProduct = () =>
  useServiceMutation((body) => api.post('/products', body).then((res) => res.data.product))
export const useUpdateProduct = () =>
  useServiceMutation(({ id, ...changes }) => api.patch(`/products/${id}`, changes).then((res) => res.data.product))
export const useImportProducts = () => useServiceMutation((body) => api.post('/products/import', body).then(data))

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
