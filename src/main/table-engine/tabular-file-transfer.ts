import { unzipSync, zipSync, strFromU8, strToU8 } from 'fflate'
import {
  SELECT_COLORS,
  type CatalogField,
  type FieldDefinition,
  type SelectOptionDefinition,
  type TabularFormat,
  type TabularImportColumnMapping,
  type TabularImportPreview,
  type TabularImportRequest,
  type TabularImportResult
} from '@shared/catalog/catalog-types'
import { JimoError } from '@shared/errors/jimo-error'
import { assertValidLogicalId } from '@shared/identifiers/sql-identifier-guard'
import type {
  ExportTabularInput,
  ExportTabularOutput,
  TabularExportValueMode
} from '@shared/rpc/backend-rpc-contract'
import {
  QUERY_DSL_LIMITS,
  type DataRecord,
  type QueryExpandSpec,
  type RecordQueryRequest,
  type TypedQueryValue
} from '@shared/query-dsl/query-dsl-types'
import type { TableEngine } from './table-engine'
import { stripControlCharacters } from './control-character-filter'

const MAX_ZIP_ENTRIES = 5_000
const MAX_UNCOMPRESSED_BYTES = 50 * 1024 * 1024
const PREVIEW_SAMPLE_ROWS = 20
const MAX_IMPORT_SELECT_OPTIONS = 1_000
const MAX_SELECT_LABEL_LENGTH = 200
const MAX_EXPORT_EXPAND_CHUNK = 20
const XLSX_MIME =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const CSV_MIME = 'text/csv;charset=utf-8'

interface ParsedTabularFile {
  headers: string[]
  rows: string[][]
}

function invalidImport(message: string, details?: Record<string, unknown>): never {
  throw new JimoError('IMPORT_INVALID', message, details)
}

function decodeBase64(value: string): Uint8Array {
  const normalized = typeof value === 'string' ? value.replace(/\s+/g, '') : ''
  if (
    normalized.length === 0 ||
    normalized.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(normalized)
  ) {
    invalidImport('fileBytesBase64 must be valid base64')
  }
  return Buffer.from(normalized, 'base64')
}

function decodeXml(value: string): string {
  return value.replace(/&(#x?[0-9a-fA-F]+|amp|lt|gt|quot|apos);/g, (entity, code: string) => {
    if (code === 'amp') return '&'
    if (code === 'lt') return '<'
    if (code === 'gt') return '>'
    if (code === 'quot') return '"'
    if (code === 'apos') return "'"
    if (code.startsWith('#x')) {
      return String.fromCodePoint(Number.parseInt(code.slice(2), 16))
    }
    if (code.startsWith('#')) {
      return String.fromCodePoint(Number.parseInt(code.slice(1), 10))
    }
    return entity
  })
}

function encodeXml(value: string): string {
  return stripControlCharacters(value.replace(/[\t\n\r]/g, ' '))
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

export function parseCsvFile(text: string): string[][] {
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let inQuotes = false
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index] as string
    if (inQuotes) {
      if (character === '"') {
        if (source[index + 1] === '"') {
          field += '"'
          index += 1
        } else {
          inQuotes = false
        }
      } else {
        field += character
      }
      continue
    }
    if (character === '"') {
      inQuotes = true
    } else if (character === ',') {
      row.push(field)
      field = ''
    } else if (character === '\n') {
      row.push(field)
      rows.push(row)
      row = []
      field = ''
    } else if (character !== '\r') {
      field += character
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field)
    rows.push(row)
  }
  return rows.filter((candidate) => candidate.some((value) => value.length > 0))
}

/**
 * Prefixes spreadsheet formula triggers in display CSV with an apostrophe so spreadsheet apps
 * treat the label as text; raw CSV and numeric values stay untouched.
 */
export function neutralizeDisplayCsvFormula(value: unknown): unknown {
  if (typeof value !== 'string') {
    return value
  }
  return /^[\t\r]|^[ \t\r\n]*[=+\-@]/.test(value) ? `'${value}` : value
}

function csvCell(value: unknown): string {
  if (value === null || value === undefined) {
    return ''
  }
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

export function generateCsvFile(rows: unknown[][]): string {
  const body = rows.map((row) => row.map(csvCell).join(',')).join('\r\n')
  return `\uFEFF${body}\r\n`
}

function columnName(index: number): string {
  let value = index + 1
  let name = ''
  while (value > 0) {
    const remainder = (value - 1) % 26
    name = String.fromCharCode(65 + remainder) + name
    value = Math.floor((value - 1) / 26)
  }
  return name
}

function xlsxCell(value: unknown, rowIndex: number, columnIndex: number, shared: string[]): string {
  const reference = `${columnName(columnIndex)}${rowIndex + 1}`
  if (value === null || value === undefined || value === '') {
    return ''
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return `<c r="${reference}"><v>${value}</v></c>`
  }
  if (typeof value === 'boolean') {
    return `<c r="${reference}" t="b"><v>${value ? 1 : 0}</v></c>`
  }
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  let sharedIndex = shared.indexOf(text)
  if (sharedIndex < 0) {
    sharedIndex = shared.length
    shared.push(text)
  }
  return `<c r="${reference}" t="s"><v>${sharedIndex}</v></c>`
}

export function generateXlsxFile(rows: unknown[][]): Uint8Array {
  const shared: string[] = []
  const rowXml = rows
    .map((row, rowIndex) => {
      const cells = row
        .map((value, columnIndex) => xlsxCell(value, rowIndex, columnIndex, shared))
        .join('')
      return `<row r="${rowIndex + 1}">${cells}</row>`
    })
    .join('')
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowXml}</sheetData></worksheet>`
  const sharedStrings = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${shared.length}" uniqueCount="${shared.length}">${shared
    .map((value) => `<si><t xml:space="preserve">${encodeXml(value)}</t></si>`)
    .join('')}</sst>`
  const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`
  const workbookRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>`
  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>`
  return zipSync({
    '[Content_Types].xml': strToU8(contentTypes),
    '_rels/.rels': strToU8(rootRels),
    'xl/workbook.xml': strToU8(workbook),
    'xl/_rels/workbook.xml.rels': strToU8(workbookRels),
    'xl/sharedStrings.xml': strToU8(sharedStrings),
    'xl/worksheets/sheet1.xml': strToU8(sheet)
  })
}

function parseSharedStrings(xml: string): string[] {
  const strings: string[] = []
  for (const match of xml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) {
    const content = match[1] ?? ''
    const text = [...content.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)]
      .map((part) => decodeXml(part[1] ?? ''))
      .join('')
    strings.push(text)
  }
  return strings
}

function readCellValue(
  attrs: string,
  body: string,
  sharedStrings: string[],
  fallbackColumn: number
): { column: number; value: string } {
  const refMatch = /\br="([A-Za-z]+)\d+"/.exec(attrs)
  const column = refMatch?.[1]
    ? Array.from(refMatch[1].toUpperCase()).reduce(
        (total, character) => total * 26 + character.charCodeAt(0) - 64,
        0
      ) - 1
    : fallbackColumn
  const type = /\bt="([^"]*)"/.exec(attrs)?.[1] ?? ''
  if (type === 'inlineStr') {
    const text = [...body.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)]
      .map((part) => decodeXml(part[1] ?? ''))
      .join('')
    return { column, value: text }
  }
  const valueMatch = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(body)
  const raw = decodeXml(valueMatch?.[1] ?? '')
  if (type === 's') {
    return { column, value: sharedStrings[Number(raw)] ?? '' }
  }
  if (type === 'b') {
    return { column, value: raw === '1' ? 'TRUE' : 'FALSE' }
  }
  if (type === 'str' || type === 'e') {
    return { column, value: raw }
  }
  return { column, value: raw }
}

function parseWorksheetXml(xml: string, sharedStrings: string[]): string[][] {
  const rows: string[][] = []
  for (const rowMatch of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const row: string[] = []
    let fallbackColumn = 0
    for (const cellMatch of (rowMatch[1] ?? '').matchAll(
      /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g
    )) {
      const attrs = cellMatch[1] ?? ''
      const body = cellMatch[2] ?? ''
      const { column, value } = readCellValue(attrs, body, sharedStrings, fallbackColumn)
      while (row.length < column) {
        row.push('')
      }
      row[column] = value
      fallbackColumn = column + 1
    }
    if (row.some((value) => value.length > 0)) {
      rows.push(row)
    }
  }
  return rows
}

function unzipXlsxWithBudget(bytes: Uint8Array): Record<string, Uint8Array> {
  let entryCount = 0
  let totalBytes = 0
  try {
    return unzipSync(bytes, {
      filter: (file) => {
        entryCount += 1
        totalBytes += file.originalSize
        if (entryCount > MAX_ZIP_ENTRIES) {
          invalidImport(`XLSX contains more than ${MAX_ZIP_ENTRIES} ZIP entries`)
        }
        if (totalBytes > MAX_UNCOMPRESSED_BYTES) {
          invalidImport('XLSX uncompressed content exceeds the 50 MiB safety budget')
        }
        return true
      }
    })
  } catch (error) {
    if (error instanceof JimoError) {
      throw error
    }
    invalidImport(
      `Invalid XLSX archive: ${error instanceof Error ? error.message : String(error)}`
    )
  }
}

export function parseXlsxFile(bytes: Uint8Array): string[][] {
  const files = unzipXlsxWithBudget(bytes)
  const sheetPath =
    'xl/worksheets/sheet1.xml' in files
      ? 'xl/worksheets/sheet1.xml'
      : Object.keys(files)
          .filter((path) => /^xl\/worksheets\/[^/]+\.xml$/.test(path))
          .sort()[0]
  if (!sheetPath) {
    invalidImport('XLSX is missing a worksheet')
  }
  const sharedStrings = files['xl/sharedStrings.xml']
    ? parseSharedStrings(strFromU8(files['xl/sharedStrings.xml'] as Uint8Array))
    : []
  return parseWorksheetXml(strFromU8(files[sheetPath] as Uint8Array), sharedStrings)
}

function parseTabularBytes(format: TabularFormat, bytes: Uint8Array): string[][] {
  if (format === 'csv') {
    return parseCsvFile(new TextDecoder().decode(bytes))
  }
  if (format === 'xlsx') {
    return parseXlsxFile(bytes)
  }
  invalidImport(`Unsupported tabular format: ${String(format)}`)
}

function parseTabularFile(format: TabularFormat, base64: string): ParsedTabularFile {
  const rows = parseTabularBytes(format, decodeBase64(base64))
  const [headerRow, ...dataRows] = rows
  if (!headerRow || headerRow.every((header) => header.trim().length === 0)) {
    invalidImport('Tabular file has no header row')
  }
  if (headerRow.some((header) => header.trim().length === 0)) {
    invalidImport('Tabular header cells must not be empty')
  }
  const headers = headerRow.map((header) => header.trim())
  if (new Set(headers).size !== headers.length) {
    invalidImport('Tabular header names must be unique')
  }
  return { headers, rows: dataRows }
}

function selectOptionsOf(field: CatalogField): SelectOptionDefinition[] {
  if (field.definition.type !== 'single_select' && field.definition.type !== 'multi_select') {
    return []
  }
  return field.definition.config.options
}

/** Import accepts both JSON string arrays and comma/Chinese-comma delimited select values. */
function parseImportMultiSelectTokens(raw: string): string[] {
  if (raw.startsWith('[')) {
    try {
      const parsed = JSON.parse(raw) as unknown
      if (Array.isArray(parsed) && parsed.every((item) => typeof item === 'string')) {
        return (parsed as string[]).map((item) => item.trim()).filter((item) => item.length > 0)
      }
    } catch {
      // Fall through to the delimiter parser below.
    }
  }
  return raw
    .split(/[,，]/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0)
}

function resolveImportOptionKey(
  field: CatalogField,
  rawToken: string,
  rowNumber: number
): string {
  const token = rawToken.trim()
  const options = selectOptionsOf(field)
  const exactKey = options.find((option) => option.key === token)
  if (exactKey) {
    return exactKey.key
  }
  const exactLabels = options.filter((option) => option.label === token)
  if (exactLabels.length === 1) {
    return exactLabels[0]!.key
  }
  if (exactLabels.length > 1) {
    invalidImport(`Row ${rowNumber}: ambiguous option label "${token}" for ${field.displayName}`)
  }
  const lower = token.toLowerCase()
  const insensitiveKeys = options.filter((option) => option.key.toLowerCase() === lower)
  if (insensitiveKeys.length === 1) {
    return insensitiveKeys[0]!.key
  }
  if (insensitiveKeys.length > 1) {
    invalidImport(`Row ${rowNumber}: ambiguous option key "${token}" for ${field.displayName}`)
  }
  const insensitiveLabels = options.filter((option) => option.label.toLowerCase() === lower)
  if (insensitiveLabels.length === 1) {
    return insensitiveLabels[0]!.key
  }
  if (insensitiveLabels.length > 1) {
    invalidImport(`Row ${rowNumber}: ambiguous option label "${token}" for ${field.displayName}`)
  }
  invalidImport(`Row ${rowNumber}: option "${token}" does not exist in ${field.displayName}`)
}

function buildImportSelectOptions(
  rows: string[][],
  sourceIndex: number,
  fieldType: 'single_select' | 'multi_select',
  columnLabel: string
): SelectOptionDefinition[] {
  const seenLabels = new Set<string>()
  const labels: string[] = []
  for (const row of rows) {
    const raw = (row[sourceIndex] ?? '').trim()
    if (raw.length === 0) {
      continue
    }
    const tokens = fieldType === 'multi_select' ? parseImportMultiSelectTokens(raw) : [raw]
    for (const token of tokens) {
      const label = token.trim()
      if (label.length === 0 || seenLabels.has(label)) {
        continue
      }
      seenLabels.add(label)
      labels.push(label)
      if (labels.length > MAX_IMPORT_SELECT_OPTIONS) {
        invalidImport(
          `Column "${columnLabel}" has more than ${MAX_IMPORT_SELECT_OPTIONS} distinct select options`
        )
      }
    }
  }
  const usedKeys = new Set<string>()
  let keyCounter = 0
  return labels.map((label, index) => {
    if (label.length > MAX_SELECT_LABEL_LENGTH) {
      invalidImport(
        `Column "${columnLabel}" option label exceeds ${MAX_SELECT_LABEL_LENGTH} characters`
      )
    }
    let key: string
    do {
      keyCounter += 1
      key = `opt_${keyCounter}`
    } while (usedKeys.has(key) || seenLabels.has(key))
    usedKeys.add(key)
    const color = SELECT_COLORS[index % SELECT_COLORS.length] ?? 'gray'
    return { key, label, color }
  })
}

function coerceCellValue(field: CatalogField, raw: string, rowNumber: number): unknown {
  const value = raw.trim()
  if (value.length === 0 && field.definition.nullable) {
    return null
  }
  try {
    switch (field.fieldType) {
      case 'integer': {
        const parsed = Number(value)
        if (!Number.isSafeInteger(parsed)) {
          invalidImport(`Row ${rowNumber}: ${field.displayName} requires an integer`)
        }
        return parsed
      }
      case 'decimal': {
        const parsed = Number(value)
        if (!Number.isFinite(parsed)) {
          invalidImport(`Row ${rowNumber}: ${field.displayName} requires a decimal`)
        }
        return parsed
      }
      case 'boolean': {
        const normalized = value.toLowerCase()
        if (
          normalized === 'true' ||
          normalized === '1' ||
          normalized === 'yes' ||
          normalized === '是'
        ) {
          return true
        }
        if (
          normalized === 'false' ||
          normalized === '0' ||
          normalized === 'no' ||
          normalized === '否'
        ) {
          return false
        }
        invalidImport(`Row ${rowNumber}: ${field.displayName} requires a boolean`)
      }
      case 'single_select':
        return resolveImportOptionKey(field, value, rowNumber)
      case 'multi_select': {
        if (value.length === 0) {
          return null
        }
        const resolved = parseImportMultiSelectTokens(value).map((token) =>
          resolveImportOptionKey(field, token, rowNumber)
        )
        return [...new Set(resolved)]
      }
      case 'date':
      case 'datetime':
      case 'url':
      case 'email':
        return value
      case 'attachment':
      case 'json':
        return value.length === 0 ? null : (JSON.parse(value) as unknown)
      case 'relation': {
        const config = field.definition.type === 'relation' ? field.definition.config : null
        if (config?.cardinality === 'MULTIPLE') {
          return value.length === 0 ? [] : (JSON.parse(value) as unknown)
        }
        return value
      }
      default:
        return raw
    }
  } catch (error) {
    if (error instanceof JimoError) {
      throw error
    }
    invalidImport(`Row ${rowNumber}: invalid value for ${field.displayName}`)
  }
}

function queryValueForField(field: CatalogField, value: unknown): TypedQueryValue {
  switch (field.fieldType) {
    case 'integer':
      return { type: 'INTEGER', value }
    case 'decimal':
      return { type: 'DECIMAL', value }
    case 'boolean':
      return { type: 'BOOLEAN', value }
    case 'date':
      return { type: 'DATE', value }
    case 'datetime':
      return { type: 'DATETIME', value }
    case 'multi_select':
      return { type: 'STRING_ARRAY', value }
    case 'relation': {
      const config = field.definition.type === 'relation' ? field.definition.config : null
      return {
        type: config?.cardinality === 'MULTIPLE' ? 'RECORD_ID_ARRAY' : 'RECORD_ID',
        value
      }
    }
    case 'json':
    case 'attachment':
      return { type: 'JSON', value }
    default:
      return { type: 'STRING', value }
  }
}

function parseExportValueMode(value: unknown): TabularExportValueMode | undefined {
  if (value === undefined) {
    return undefined
  }
  if (value === 'raw' || value === 'display') {
    return value
  }
  invalidImport("valueMode must be 'raw' or 'display'")
}

function displaySelectLabel(field: CatalogField, key: string): string {
  const option = selectOptionsOf(field).find((candidate) => candidate.key === key)
  return option ? option.label : key
}

export function formatCellForDisplayExport(field: CatalogField, record: DataRecord): unknown {
  const raw = record.fields[field.fieldId]
  if (raw === null || raw === undefined) {
    return null
  }
  switch (field.fieldType) {
    case 'single_select':
      return displaySelectLabel(field, String(raw))
    case 'multi_select': {
      if (!Array.isArray(raw)) {
        return String(raw)
      }
      return raw.map((item) => displaySelectLabel(field, String(item))).join(', ')
    }
    case 'relation': {
      const expanded = record.expandedRelations?.[field.fieldId]
      if (Array.isArray(expanded) && expanded.length > 0) {
        return expanded.map((item) => item.label || item.recordId).join(', ')
      }
      if (Array.isArray(raw)) {
        return raw.map((item) => String(item)).join(', ')
      }
      return String(raw)
    }
    case 'attachment': {
      if (!Array.isArray(raw)) {
        return String(raw)
      }
      return raw
        .map((item) => {
          if (item && typeof item === 'object') {
            const candidate = item as Record<string, unknown>
            if (typeof candidate.fileName === 'string' && candidate.fileName.length > 0) {
              return candidate.fileName
            }
            if (
              typeof candidate.attachmentId === 'string' &&
              candidate.attachmentId.length > 0
            ) {
              return candidate.attachmentId
            }
          }
          return String(item)
        })
        .join(', ')
    }
    case 'boolean':
      return raw === true ? '是' : '否'
    case 'json':
      return typeof raw === 'string' ? raw : JSON.stringify(raw)
    default:
      return raw
  }
}

function displayExportExpandChunks(
  query: RecordQueryRequest,
  fields: CatalogField[]
): QueryExpandSpec[][] {
  const callerExpands = Array.isArray(query.expands) ? query.expands : []
  const merged = [...callerExpands]
  const seen = new Set(merged.map((expand) => expand.fieldId))
  for (const field of fields) {
    if (field.fieldType !== 'relation' || seen.has(field.fieldId)) {
      continue
    }
    seen.add(field.fieldId)
    merged.push({ fieldId: field.fieldId })
  }
  const chunks: QueryExpandSpec[][] = []
  for (let start = 0; start < merged.length; start += MAX_EXPORT_EXPAND_CHUNK) {
    chunks.push(merged.slice(start, start + MAX_EXPORT_EXPAND_CHUNK))
  }
  return chunks
}

function parseExportRecordIds(value: unknown): string[] | undefined {
  if (value === undefined) {
    return undefined
  }
  if (!Array.isArray(value) || value.length === 0) {
    invalidImport('recordIds must be a non-empty array of record ids')
  }
  if (value.length > QUERY_DSL_LIMITS.maxChangeSetOps) {
    invalidImport(
      `recordIds supports at most ${QUERY_DSL_LIMITS.maxChangeSetOps} record ids`
    )
  }
  const seen = new Set<string>()
  const recordIds: string[] = []
  for (const entry of value) {
    if (typeof entry !== 'string' || entry.trim().length === 0) {
      invalidImport('recordIds entries must be non-empty logical record ids')
    }
    let recordId: string
    try {
      recordId = assertValidLogicalId(entry, 'record id')
    } catch {
      invalidImport(`Invalid recordId in recordIds: ${entry}`)
    }
    if (seen.has(recordId)) {
      invalidImport(`Duplicate recordId in recordIds: ${recordId}`)
    }
    seen.add(recordId)
    recordIds.push(recordId)
  }
  return recordIds
}

function safeDownloadName(displayName: string, tableId: string): string {
  const cleaned = stripControlCharacters(
    displayName.replace(/[\\/:*?"<>|]/g, '_')
  ).trim()
  return (cleaned.length > 0 ? cleaned : tableId).slice(0, 80)
}

/** Parses, atomically imports and exports CSV/XLSX files for one TableEngine. */
export class TabularFileTransferService {
  constructor(private readonly engine: TableEngine) {}

  preview(format: TabularFormat, fileBytesBase64: string): TabularImportPreview {
    const parsed = parseTabularFile(format, fileBytesBase64)
    return {
      headers: parsed.headers,
      sampleRows: parsed.rows.slice(0, PREVIEW_SAMPLE_ROWS).map((row) =>
        Object.fromEntries(parsed.headers.map((header, index) => [header, row[index] ?? '']))
      ),
      totalRowsEstimate: parsed.rows.length
    }
  }

  executeTabularImport(input: TabularImportRequest): TabularImportResult {
    if (!input || typeof input !== 'object') {
      invalidImport('Tabular import request must be an object')
    }
    const parsed = parseTabularFile(input.format, input.fileBytesBase64)
    if (!Array.isArray(input.mappings) || input.mappings.length === 0) {
      invalidImport('Tabular import requires at least one column mapping')
    }
    const headerIndex = new Map(parsed.headers.map((header, index) => [header, index]))
    const createdFieldIds: string[] = []
    let insertedCount = 0
    let updatedCount = 0

    this.engine.database.transaction(() => {
      this.engine.catalog.getTable(input.baseId, input.tableId)
      let fields = this.engine.catalog.listFields(input.tableId)
      const targetFieldIds: string[] = []
      for (const mapping of input.mappings) {
        if (mapping.targetFieldId) {
          const field = fields.find((candidate) => candidate.fieldId === mapping.targetFieldId)
          if (!field) {
            invalidImport(`Unknown target field: ${mapping.targetFieldId}`)
          }
          targetFieldIds.push(field.fieldId)
          continue
        }
        if (!mapping.createField) {
          invalidImport(`No target field or createField for ${mapping.sourceHeader}`)
        }
        let definition: FieldDefinition | undefined
        const createFieldType = mapping.createField.fieldType
        if (createFieldType === 'single_select' || createFieldType === 'multi_select') {
          const sourceIndex = headerIndex.get(mapping.sourceHeader)
          if (sourceIndex === undefined) {
            invalidImport(`CSV header not found: ${mapping.sourceHeader}`)
          }
          const options = buildImportSelectOptions(
            parsed.rows,
            sourceIndex,
            createFieldType,
            mapping.sourceHeader
          )
          definition = {
            type: createFieldType,
            config: { options },
            nullable: true,
            defaultValue: null
          }
        }
        const created = this.engine.catalog.createField({
          baseId: input.baseId,
          tableId: input.tableId,
          displayName: mapping.createField.displayName,
          fieldType: createFieldType,
          definition
        })
        createdFieldIds.push(created.fieldId)
        targetFieldIds.push(created.fieldId)
      }
      fields = this.engine.catalog.listFields(input.tableId)
      const fieldById = new Map(fields.map((field) => [field.fieldId, field]))
      const targetFields = targetFieldIds.map((fieldId) => fieldById.get(fieldId) as CatalogField)
      const upsertField = input.upsertUniqueFieldId
        ? fieldById.get(input.upsertUniqueFieldId)
        : undefined
      if (input.upsertUniqueFieldId) {
        if (!upsertField) {
          invalidImport(`Unknown upsert field: ${input.upsertUniqueFieldId}`)
        }
        if (!upsertField.unique) {
          invalidImport('Upsert field must have a unique index')
        }
        if (!targetFieldIds.includes(upsertField.fieldId)) {
          invalidImport('Upsert field must be included in the column mappings')
        }
      }

      for (const [rowIndex, row] of parsed.rows.entries()) {
        const rowNumber = rowIndex + 2
        const values: Record<string, unknown> = {}
        for (const [mappingIndex, mapping] of input.mappings.entries()) {
          const sourceIndex = headerIndex.get(mapping.sourceHeader)
          if (sourceIndex === undefined) {
            invalidImport(`CSV header not found: ${mapping.sourceHeader}`)
          }
          const field = targetFields[mappingIndex]
          if (!field) {
            invalidImport(`Target field is unavailable for ${mapping.sourceHeader}`)
          }
          values[field.fieldId] = coerceCellValue(field, row[sourceIndex] ?? '', rowNumber)
        }
        if (upsertField) {
          const uniqueValue = values[upsertField.fieldId]
          if (uniqueValue === null || uniqueValue === undefined || uniqueValue === '') {
            invalidImport(`Row ${rowNumber}: upsert field ${upsertField.displayName} is required`)
          }
          const existing = this.engine.records.queryRecords(input.baseId, input.tableId, {
            filter: {
              kind: 'predicate',
              fieldId: upsertField.fieldId,
              operator: 'EQ',
              value: queryValueForField(upsertField, uniqueValue)
            },
            limit: 1
          }).records[0]
          if (existing) {
            this.engine.records.commitChangeSet(input.baseId, input.tableId, {
              operations: [
                {
                  kind: 'UPDATE',
                  recordId: existing.id,
                  expectedVersion: existing.version,
                  fields: values
                }
              ]
            })
            updatedCount += 1
          } else {
            this.engine.records.commitChangeSet(input.baseId, input.tableId, {
              operations: [{ kind: 'CREATE', fields: values }]
            })
            insertedCount += 1
          }
        } else {
          this.engine.records.commitChangeSet(input.baseId, input.tableId, {
            operations: [{ kind: 'CREATE', fields: values }]
          })
          insertedCount += 1
        }
      }
    })
    return { insertedCount, updatedCount, createdFieldIds }
  }

  private attachExtraDisplayRelationExpands(
    baseId: string,
    tableId: string,
    pageRecords: DataRecord[],
    chunks: QueryExpandSpec[][]
  ): void {
    const recordIds = pageRecords.map((record) => record.id)
    const recordById = new Map(pageRecords.map((record) => [record.id, record]))
    for (const chunk of chunks) {
      const expandedPage = this.engine.records.queryRecordsByRecordIds(
        baseId,
        tableId,
        {
          filter: { kind: 'matchAll' },
          expands: chunk,
          limit: pageRecords.length
        },
        recordIds
      )
      for (const expandedRecord of expandedPage.records) {
        const target = recordById.get(expandedRecord.id)
        if (!target || !expandedRecord.expandedRelations) {
          continue
        }
        target.expandedRelations = {
          ...target.expandedRelations,
          ...expandedRecord.expandedRelations
        }
      }
    }
  }

  exportTabular(input: ExportTabularInput): ExportTabularOutput {
    const valueMode = parseExportValueMode(input.valueMode)
    const schema = this.engine.catalog.getBaseSchema(input.baseId)
    const table = schema.tables.find((candidate) => candidate.tableId === input.tableId)
    if (!table) {
      invalidImport(`Unknown table: ${input.tableId}`)
    }
    const tableFields = schema.fieldsByTableId[input.tableId] ?? []
    let fields = tableFields
    if (input.fieldIds !== undefined) {
      if (input.fieldIds.length === 0) {
        invalidImport('fieldIds cannot be empty')
      }
      const seenFieldIds = new Set<string>()
      for (const fieldId of input.fieldIds) {
        if (seenFieldIds.has(fieldId)) {
          invalidImport(`Duplicate fieldId in fieldIds: ${fieldId}`)
        }
        seenFieldIds.add(fieldId)
      }
      fields = input.fieldIds.map((fieldId) => {
        const field = tableFields.find((candidate) => candidate.fieldId === fieldId)
        if (!field) {
          invalidImport(`Unknown field: ${fieldId}`)
        }
        return field
      })
    }
    const recordIds = parseExportRecordIds(input.recordIds)
    const resolvedQuery = this.engine.resolveQueryRequest(
      input.baseId,
      input.tableId,
      input.query ?? {}
    )
    const callerExpands = resolvedQuery.expands
    // Keep the public >20 expands rejection intact; only auto-added relation expands are chunked.
    const canChunkDisplayExpands =
      valueMode === 'display' &&
      (callerExpands === undefined ||
        (Array.isArray(callerExpands) &&
          callerExpands.length <= MAX_EXPORT_EXPAND_CHUNK))
    const expandChunks = canChunkDisplayExpands
      ? displayExportExpandChunks(resolvedQuery, fields)
      : []
    const query: RecordQueryRequest =
      expandChunks.length > 0
        ? { ...resolvedQuery, expands: expandChunks[0] }
        : resolvedQuery
    const extraExpandChunks = expandChunks.slice(1)
    const records: DataRecord[] = []
    const pageLimit = query.limit ?? 500
    let offset = query.offset ?? 0
    for (;;) {
      const pageQuery: RecordQueryRequest = {
        ...query,
        limit: pageLimit,
        offset
      }
      const page =
        recordIds === undefined
          ? this.engine.records.queryRecords(input.baseId, input.tableId, pageQuery)
          : this.engine.records.queryRecordsByRecordIds(
              input.baseId,
              input.tableId,
              pageQuery,
              recordIds
            )
      if (extraExpandChunks.length > 0 && page.records.length > 0) {
        this.attachExtraDisplayRelationExpands(
          input.baseId,
          input.tableId,
          page.records,
          extraExpandChunks
        )
      }
      records.push(...page.records)
      if (query.limit !== undefined || !page.hasMore) {
        break
      }
      offset += page.limit
    }
    const neutralizeCell =
      input.format === 'csv' && valueMode === 'display'
        ? neutralizeDisplayCsvFormula
        : (value: unknown): unknown => value
    const rows: unknown[][] = [
      fields.map((field) => neutralizeCell(field.displayName)),
      ...records.map((record) =>
        fields.map((field) =>
          neutralizeCell(
            valueMode === 'display'
              ? formatCellForDisplayExport(field, record)
              : record.fields[field.fieldId]
          )
        )
      )
    ]
    const safeName = safeDownloadName(table.displayName, table.tableId)
    if (input.format === 'xlsx') {
      return {
        fileName: `${safeName}.xlsx`,
        mimeType: XLSX_MIME,
        bytesBase64: Buffer.from(generateXlsxFile(rows)).toString('base64'),
        rowCount: records.length
      }
    }
    if (input.format === 'csv') {
      return {
        fileName: `${safeName}.csv`,
        mimeType: CSV_MIME,
        bytesBase64: Buffer.from(generateCsvFile(rows), 'utf8').toString('base64'),
        rowCount: records.length
      }
    }
    invalidImport(`Unsupported tabular format: ${String(input.format)}`)
  }
}

export type { TabularImportColumnMapping }
