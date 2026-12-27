/**
 * Reads spreadsheets in the browser into plain rows of text: .xlsx (Excel 2007 and later) and
 * .csv. No library: an .xlsx file is a zip of XML files, unpacked with the browser's own
 * DecompressionStream and read with DOMParser.
 *
 *   const { sheets } = await readSpreadsheet(file)   // [{ name, rows: [['S.NO', 'EMPLOYEE NAME', …], …] }]
 *
 * Row and column positions are kept (empty cells are ''), so row 3 in Excel is rows[2].
 * Excel date cells come through as their serial number ("46357"); the server reads those.
 */

const MAX_ROWS = 500
const MAX_COLUMNS = 60
const MAX_SHEETS = 30

/** Splits CSV text into rows of cells (handles quotes, commas and new lines inside quotes). */
export function parseCsv(text) {
  const rows = []
  let row = []
  let cell = ''
  let quoted = false
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') {
        cell += '"'
        index += 1
      } else if (char === '"') quoted = false
      else cell += char
    } else if (char === '"') quoted = true
    else if (char === ',') {
      row.push(cell)
      cell = ''
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[index + 1] === '\n') index += 1
      row.push(cell)
      rows.push(row)
      row = []
      cell = ''
    } else cell += char
  }
  if (cell || row.length) {
    row.push(cell)
    rows.push(row)
  }
  return rows.filter((cells) => cells.some((value) => value.trim()))
}

// ---- Zip -----------------------------------------------------------------------------------

/** The files inside a zip: { [path]: () => Promise<string> }, read lazily. */
function readZip(buffer) {
  const view = new DataView(buffer)
  const bytes = new Uint8Array(buffer)
  // The end-of-central-directory record is in the last 64 KB.
  let end = -1
  for (let index = buffer.byteLength - 22; index >= Math.max(0, buffer.byteLength - 65_557); index -= 1) {
    if (view.getUint32(index, true) === 0x06054b50) {
      end = index
      break
    }
  }
  if (end === -1) throw new Error('This file isn’t a readable Excel file.')
  const count = view.getUint16(end + 10, true)
  let at = view.getUint32(end + 16, true)
  const decoder = new TextDecoder()
  const entries = {}
  for (let index = 0; index < count; index += 1) {
    if (view.getUint32(at, true) !== 0x02014b50) break
    const method = view.getUint16(at + 10, true)
    const size = view.getUint32(at + 20, true)
    const nameLength = view.getUint16(at + 28, true)
    const extraLength = view.getUint16(at + 30, true)
    const commentLength = view.getUint16(at + 32, true)
    const local = view.getUint32(at + 42, true)
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength))
    entries[name] = async () => {
      const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true)
      const data = bytes.subarray(start, start + size)
      if (method === 0) return decoder.decode(data)
      if (method !== 8) throw new Error('This Excel file uses a format we can’t read. Save it again as .xlsx.')
      const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
      return new Response(stream).text()
    }
    at += 46 + nameLength + extraLength + commentLength
  }
  return entries
}

// ---- Excel ---------------------------------------------------------------------------------

const xml = (text) => new DOMParser().parseFromString(text, 'application/xml')
// Works whether or not the file uses a namespace prefix (<c> or <x:c>).
const all = (node, tag) => [...node.getElementsByTagNameNS('*', tag)]

/** The text of a shared string or inline string, without phonetic hints (<rPh>). */
function textOf(node) {
  return all(node, 't')
    .filter((t) => t.parentElement?.localName !== 'rPh')
    .map((t) => t.textContent)
    .join('')
}

/** "AB12" -> 27 (zero-based column). */
function columnIndex(ref) {
  let number = 0
  for (const char of ref.replace(/\d+$/, '')) number = number * 26 + (char.charCodeAt(0) - 64)
  return number - 1
}

/**
 * A number cell as text. Some exports write a phone number as "9.19550000004E11" or "919550000004.0":
 * every digit is there, so it reads as 919550000004. Text cells are never touched.
 */
function numberText(raw) {
  const value = Number(raw)
  return raw.trim() && Number.isSafeInteger(value) ? String(value) : raw
}

/** "worksheets/sheet1.xml" or "/xl/worksheets/sheet1.xml" -> "xl/worksheets/sheet1.xml" */
const sheetPath = (target) => (target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`)

async function readXlsx(buffer, maxRows) {
  const zip = readZip(buffer)
  if (!zip['xl/workbook.xml']) throw new Error('This file isn’t a readable Excel file.')
  const workbook = xml(await zip['xl/workbook.xml']())
  const rels = zip['xl/_rels/workbook.xml.rels'] ? xml(await zip['xl/_rels/workbook.xml.rels']()) : null
  const targets = new Map(rels ? all(rels, 'Relationship').map((rel) => [rel.getAttribute('Id'), rel.getAttribute('Target')]) : [])
  const shared = zip['xl/sharedStrings.xml'] ? all(xml(await zip['xl/sharedStrings.xml']()), 'si').map(textOf) : []

  const sheets = []
  const listed = all(workbook, 'sheet').slice(0, MAX_SHEETS)
  for (const [index, sheet] of listed.entries()) {
    // The relationship id attribute is "r:id" in the relationships namespace.
    const id = [...sheet.attributes].find((attr) => attr.localName === 'id')?.value
    const target = targets.get(id)
    const path = target ? sheetPath(target) : `xl/worksheets/sheet${index + 1}.xml`
    if (!zip[path]) continue
    const doc = xml(await zip[path]())
    const rows = []
    for (const row of all(doc, 'row')) {
      const number = Number(row.getAttribute('r')) || rows.length + 1
      if (number > maxRows) break
      const cells = []
      for (const cell of all(row, 'c')) {
        const ref = cell.getAttribute('r')
        const column = ref ? columnIndex(ref) : cells.length
        if (column >= MAX_COLUMNS) continue
        const type = cell.getAttribute('t')
        const raw = all(cell, 'v')[0]?.textContent ?? ''
        let value
        if (type === 's') value = shared[Number(raw)] ?? ''
        else if (type === 'inlineStr') value = textOf(cell)
        else if (type === 'b') value = raw === '1' ? 'TRUE' : 'FALSE'
        else if (type === 'e') value = ''
        else if (!type || type === 'n') value = numberText(raw)
        else value = raw
        while (cells.length < column) cells.push('')
        cells[column] = value.slice(0, 500)
      }
      while (rows.length < number - 1) rows.push([])
      rows[number - 1] = cells
    }
    sheets.push({ name: sheet.getAttribute('name') ?? `Sheet ${index + 1}`, rows })
  }
  return sheets
}

/**
 * Reads a chosen file. Throws an Error with a message for people when it can't.
 * `maxRows`: rows read per sheet (500 unless a page needs more, e.g. customer imports).
 */
export async function readSpreadsheet(file, { maxRows = MAX_ROWS } = {}) {
  const name = file.name ?? 'file'
  const buffer = await file.arrayBuffer()
  const head = new Uint8Array(buffer.slice(0, 4))
  if (head[0] === 0xd0 && head[1] === 0xcf) {
    throw new Error(`${name} is an old Excel file (.xls). Open it in Excel, save it as .xlsx, and try again.`)
  }
  if (head[0] === 0x50 && head[1] === 0x4b) {
    if (typeof DecompressionStream === 'undefined') throw new Error('This browser can’t read Excel files. Update it, or use Chrome.')
    return { name, sheets: await readXlsx(buffer, maxRows) }
  }
  if (/\.csv$/i.test(name) || file.type === 'text/csv') {
    const text = new TextDecoder().decode(buffer).replace(/^﻿/, '')
    const rows = parseCsv(text)
      .slice(0, maxRows)
      .map((row) => row.slice(0, MAX_COLUMNS).map((cell) => cell.slice(0, 500)))
    return { name, sheets: [{ name: name.replace(/\.csv$/i, ''), rows }] }
  }
  throw new Error(`${name} isn’t an Excel (.xlsx) or CSV file.`)
}
