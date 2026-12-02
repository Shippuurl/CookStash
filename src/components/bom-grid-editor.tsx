import { useEffect, useRef, useState } from 'react'
import { DataSheetGrid, createAddRowsComponent, createContextMenuComponent, createTextColumn, keyColumn } from 'react-datasheet-grid'
import 'react-datasheet-grid/dist/style.css'
import { Button } from '@/components/ui/button'
import { bomFields, downloadBomCsv, emptyBomRow, readBomCsv, validateBom } from '@/lib/board-bom-csv'
import type { BomDraftRow } from '@/lib/board-bom-csv'
import type { BoardBomLine, BoardDesignItem } from '@/types/studio'

const textCell = createTextColumn<string>({
  deletedValue: '', parseUserInput: value => value, parsePastedValue: value => value,
})
const columns = bomFields.map(({ key, title }) => ({
  ...keyColumn<BomDraftRow>(key, textCell), title, minWidth: key === 'qtyPerBoard' ? 90 : 130,
  grow: key === 'name' || key === 'designator' ? 2 : 1,
}))
const AddRows = createAddRowsComponent({ button: '添加', unit: '行' })
const menuLabels = {
  INSERT_ROW_BELLOW: '在下方插入行', DELETE_ROW: '删除行', DELETE_ROWS: '删除选中行',
  DUPLICATE_ROW: '复制此行', DUPLICATE_ROWS: '复制选中行', COPY: '复制', CUT: '剪切', PASTE: '粘贴',
}
const ContextMenu = createContextMenuComponent(item => <>{menuLabels[item.type]}</>)

interface Props {
  board: BoardDesignItem
  onDirty: (dirty: boolean) => void
  onSaving: (busy: boolean) => void
  onCancel: () => void
  onSaved: () => void
  onSave: (id: string, version: number | null, lines: BoardBomLine[], label: string) => Promise<void>
}

export default function BomGridEditor({ board, onDirty, onSaving, onCancel, onSaved, onSave }: Props) {
  const [base] = useState(() => ({
    version: board.bomVersionId,
    rows: board.bomPreview.length ? board.bomPreview.map(line => ({
      ...line, qtyPerBoard: String(line.qtyPerBoard),
    })) : [emptyBomRow()],
  }))
  const [draft, setDraft] = useState({ rows: base.rows, label: '网格编辑' })
  const { rows, label } = draft
  const [past, setPast] = useState<typeof draft[]>([])
  const [future, setFuture] = useState<typeof draft[]>([])
  const input = useRef<HTMLInputElement>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const dirty = rows !== base.rows

  useEffect(() => {
    if (!dirty) return
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])

  function update(next: typeof draft) {
    setDraft(next)
    setError('')
    onDirty(next.rows !== base.rows)
  }
  function change(next: BomDraftRow[], versionLabel: string) {
    setPast(prev => [...prev.slice(-99), draft])
    setFuture([])
    update({ rows: next, label: versionLabel })
  }
  function undo() {
    if (!past.length) return
    setFuture([...future, draft])
    setPast(past.slice(0, -1))
    update(past[past.length - 1])
  }
  function redo() {
    if (!future.length) return
    setPast([...past, draft])
    setFuture(future.slice(0, -1))
    update(future[future.length - 1])
  }
  async function importFile(file: File) {
    setBusy(true)
    onSaving(true)
    try {
      const next = readBomCsv(await file.text())
      change(next, file.name.replace(/\.csv$/i, '') || '网格编辑')
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
      onSaving(false)
    }
  }
  async function save() {
    setError('')
    try {
      const lines = validateBom(rows)
      if (!lines.length && base.rows.some(row => row.lcscCode) && !window.confirm('保存空 BOM 并生成新版本？')) return
      setBusy(true)
      onSaving(true)
      await onSave(board.id, base.version, lines, label)
      onSaved()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      onSaving(false)
      setBusy(false)
    }
  }

  return <section aria-label="BOM 表格编辑器" className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-4">
    <div className="flex flex-wrap items-center gap-2">
      <Button size="sm" disabled={busy || !dirty} onClick={() => void save()}>保存版本</Button>
      <Button size="sm" variant="outline" disabled={busy} onClick={onCancel}>返回核算</Button>
      <Button size="sm" variant="outline" disabled={busy} onClick={() => input.current?.click()}>导入 CSV</Button>
      <input ref={input} aria-label="导入 BOM CSV" type="file" accept=".csv,text/csv" hidden onChange={e => {
        const file = e.target.files?.[0]
        e.target.value = ''
        if (file) void importFile(file)
      }} />
      <Button size="sm" variant="outline" disabled={busy} onClick={() => downloadBomCsv(rows, `${board.name}-BOM.csv`)}>导出 CSV</Button>
      <Button size="sm" variant="ghost" disabled={busy || !past.length} onClick={undo}>撤销</Button>
      <Button size="sm" variant="ghost" disabled={busy || !future.length} onClick={redo}>重做</Button>
      {dirty && <span className="text-xs text-muted-foreground">有未保存的修改</span>}
    </div>
    <p className="text-xs text-muted-foreground">双击单元格编辑，Tab 移到下一格。可以从 Excel 粘贴多行，右键行号可插入或删除行。CSV 导入、导出使用下方五列。</p>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    <div inert={busy} className="bom-editor-grid min-w-0">
      <DataSheetGrid<BomDraftRow> value={rows} columns={columns} onChange={next => change(next, label)} createRow={emptyBomRow}
        addRowsComponent={props => <AddRows {...props} />} contextMenuComponent={props => <ContextMenu {...props} />} rowHeight={36} height={Math.max(250, window.innerHeight * 0.65)} />
    </div>
  </section>
}
