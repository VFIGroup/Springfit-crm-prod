/**
 * Matching spreadsheet columns to our fields. Customers' files come in every layout, so the
 * person picks the columns; these header names pre-fill the choice.
 */
const squash = (text) => String(text ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')

/** Our field -> header names people use (compared without spaces or punctuation). */
export const CUSTOMER_FIELDS = [
  { key: 'name', label: 'Customer name', required: true, headers: ['name', 'customer', 'customername', 'customer name', 'buyer', 'client name', 'party name', 'full name'] },
  { key: 'phone', label: 'Phone', required: true, headers: ['phone', 'mobile', 'mobileno', 'mobile number', 'phone number', 'contact', 'contact no', 'contact number', 'cell', 'whatsapp'] },
  { key: 'altPhone', label: 'Second phone', headers: ['alternate', 'alt phone', 'alternate number', 'alternate mobile', 'phone 2', 'mobile 2', 'other number'] },
  { key: 'email', label: 'Email', headers: ['email', 'email id', 'emailid', 'e-mail', 'mail'] },
  { key: 'address', label: 'Address', headers: ['address', 'full address', 'customer address', 'address line', 'address 1'] },
  { key: 'city', label: 'City', headers: ['city', 'town', 'district', 'location'] },
  { key: 'state', label: 'State', headers: ['state', 'province'] },
  { key: 'pincode', label: 'Pincode', headers: ['pincode', 'pin', 'pin code', 'postal code', 'zip'] },
  { key: 'brand', label: 'Brand', headers: ['brand', 'brand name', 'make'] },
  { key: 'product', label: 'Product', headers: ['product', 'product name', 'item', 'item name', 'model', 'model name', 'description', 'mattress', 'sku name'] },
  { key: 'productCode', label: 'Product code', headers: ['product code', 'item code', 'sku', 'model code', 'article code', 'material code'] },
  { key: 'size', label: 'Size', headers: ['size', 'dimension', 'dimensions'] },
  { key: 'warrantyMonths', label: 'Warranty (months or years)', headers: ['warranty', 'warranty period', 'warranty months', 'warranty years', 'warranty term'] },
  { key: 'serialNo', label: 'Serial number', headers: ['serial', 'serial no', 'serial number', 'sr no', 'barcode', 'warranty card', 'warranty card no'] },
  { key: 'invoiceNo', label: 'Invoice number', headers: ['invoice', 'invoice no', 'invoice number', 'bill no', 'bill number', 'order id', 'order no'] },
  { key: 'purchaseDate', label: 'Purchase date', headers: ['purchase date', 'date of purchase', 'invoice date', 'bill date', 'order date', 'date', 'sale date', 'delivery date'] },
  { key: 'dealer', label: 'Bought from (shop)', headers: ['dealer', 'dealer name', 'shop', 'store', 'store name', 'retailer', 'purchased from', 'outlet'] },
  { key: 'price', label: 'Price', headers: ['price', 'amount', 'invoice amount', 'bill amount', 'value', 'mrp', 'net amount'] },
]

export const PRODUCT_FIELDS = [
  { key: 'brand', label: 'Brand', required: true, headers: ['brand'] },
  { key: 'name', label: 'Name', required: true, headers: ['name', 'product', 'product name', 'item', 'model'] },
  { key: 'code', label: 'Code / SKU', headers: ['code', 'sku', 'item code', 'product code', 'model code'] },
  { key: 'category', label: 'Type', headers: ['category', 'type'] },
  { key: 'size', label: 'Size', headers: ['size', 'dimension'] },
  { key: 'warrantyMonths', label: 'Warranty', required: true, headers: ['warranty', 'warranty months', 'warranty period', 'warranty years'] },
  { key: 'fullCoverMonths', label: 'Free replacement', headers: ['free replacement', 'full cover', 'replacement period', 'full warranty'] },
  { key: 'mrp', label: 'MRP', headers: ['mrp', 'price'] },
]

/** The row holding the column names: the first of the first 10 rows that names a required field. */
export function findHeaderRow(rows, fields) {
  const required = fields.filter((field) => field.required)
  for (let index = 0; index < Math.min(rows.length, 10); index += 1) {
    const cells = (rows[index] ?? []).map(squash)
    if (required.some((field) => field.headers.some((header) => cells.includes(squash(header))))) return index
  }
  return 0
}

/** { field: columnIndex } guessed from the header row. Each column is used once. */
export function guessMapping(header, fields) {
  const cells = header.map(squash)
  const used = new Set()
  const mapping = {}
  for (const field of fields) {
    const index = cells.findIndex((cell, i) => !used.has(i) && cell && field.headers.some((name) => squash(name) === cell))
    if (index !== -1) {
      mapping[field.key] = index
      used.add(index)
    }
  }
  return mapping
}

/** Spreadsheet rows -> [{ rowNumber, ...fields }], skipping empty rows. */
export function rowsFrom(rows, headerIndex, mapping) {
  const result = []
  for (let index = headerIndex + 1; index < rows.length; index += 1) {
    const cells = rows[index] ?? []
    if (!cells.some((cell) => String(cell ?? '').trim())) continue
    const row = { rowNumber: index + 1 }
    for (const [key, column] of Object.entries(mapping)) {
      if (column === null || column === undefined || column === '') continue
      const value = String(cells[column] ?? '').trim()
      if (value) row[key] = value
    }
    result.push(row)
  }
  return result
}

/** Downloads rows as a CSV (e.g. the rows that couldn't be imported). */
export function csvOf(header, rows) {
  const quote = (value) => {
    const text = String(value ?? '')
    // Never let a cell start a formula in Excel.
    const safe = /^[=+\-@]/.test(text) ? `'${text}` : text
    return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
  }
  return `﻿${[header, ...rows].map((row) => row.map(quote).join(',')).join('\n')}\n`
}
