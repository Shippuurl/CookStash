import Papa from 'papaparse'
import type { BoardBomLine } from '@/types/studio'

export type BomDraftRow = Record<keyof BoardBomLine, string>
export const bomFields: { key: keyof BomDraftRow; title: string; aliases: string[] }[] = [
  { key: 'lcscCode', title: '嘉立创编号', aliases: ['商品编号', 'LCSC', '立创料号', '立创编号', '供应商料号'] },
  { key: 'name', title: '器件名称', aliases: ['目录料号', '型号', '名称', 'MPN', 'Name', 'Value', 'Comment'] },
  { key: 'footprint', title: '封装', aliases: ['Footprint', 'Package'] },
  { key: 'designator', title: '位号', aliases: ['Designator', 'Reference', 'RefDes'] },
  { key: 'qtyPerBoard', title: '单板用量', aliases: ['1套用量', '单套用量', '用量', '数量', 'Quantity', 'Qty'] },
]

export function emptyBomRow(): BomDraftRow {
  return { lcscCode: '', name: '', footprint: '', designator: '', qtyPerBoard: '' }
}

export function readBomCsv(text: string): BomDraftRow[] {
  const { data, errors } = Papa.parse<string[]>(text.replace(/^\uFEFF/, ''), {
    skipEmptyLines: 'greedy', delimitersToGuess: [',', '\t', ';'],
  })
  if (errors.length) throw new Error(`CSV 格式错误：${errors[0].message}`)
  const [headers, ...rows] = data
  if (!headers) throw new Error('文件缺少表头')
  const normalized = headers.map(h => h.trim().toLowerCase())
  const mapped = bomFields.map(field => {
    const names = [field.title, field.key, ...field.aliases].map(n => n.toLowerCase())
    const exact = normalized.findIndex(h => names.includes(h))
    return exact >= 0 ? exact : normalized.findIndex(h => names.some(n => h.includes(n)))
  })
  if (mapped[0] === -1 || mapped[4] === -1) throw new Error('表头需要包含料号和单板用量两列')
  if (!rows.length) throw new Error('文件没有 BOM 明细')
  return rows.map((cells, index) => {
    if (cells.length !== headers.length) throw new Error(`第 ${index + 2} 行的列数与表头不一致`)
    const row = emptyBomRow()
    bomFields.forEach(({ key }, col) => { row[key] = cells[mapped[col]] ?? '' })
    return row
  })
}

export function downloadBomCsv(rows: BomDraftRow[], filename: string) {
  const csv = Papa.unparse({
    fields: bomFields.map(f => f.title), data: rows.map(row => bomFields.map(f => row[f.key])),
  })
  const url = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function validateBom(rows: BomDraftRow[]): BoardBomLine[] {
  return rows.flatMap((row, i) => {
    if (Object.values(row).every(cell => !cell.trim())) return []
    const code = row.lcscCode.trim().toUpperCase()
    const quantity = row.qtyPerBoard.trim()
    if (!code) throw new Error(`第 ${i + 1} 行缺少料号`)
    if (!/^\d+$/.test(quantity) || !Number.isSafeInteger(Number(quantity)) || Number(quantity) < 1) {
      throw new Error(`第 ${i + 1} 行的单板用量必须是正整数`)
    }
    return [{ lcscCode: code, qtyPerBoard: Number(quantity), name: row.name.trim() || code,
      designator: row.designator.trim() || '-', footprint: row.footprint.trim() || '-' }]
  })
}
