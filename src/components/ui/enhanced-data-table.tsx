import { useMemo, type ReactNode } from 'react'
import {
  useTable,
  type ColumnDef,
  type ColumnSizingState,
  type ColumnVisibilityState,
  type OnChangeFn,
  type Row,
  type RowData,
  type RowSelectionState,
} from '@tanstack/react-table'
import { Columns3, RotateCcw, Rows3 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import {
  enhancedTableFeatures,
  useTablePreferences,
  type EnhancedColumnMeta,
  type EnhancedTableFeatures,
  type TableDensity,
  type UseTablePreferencesResult,
} from '@/hooks/use-table-preferences'
import { useI18n } from '@/lib/i18n'
import { cn } from '@/lib/utils'

export type { EnhancedColumnMeta, EnhancedTableFeatures }

export type EnhancedColumnDef<TData extends RowData> = ColumnDef<
  EnhancedTableFeatures,
  TData,
  unknown
>

const DENSITY_CLASSES: Record<
  TableDensity,
  {
    head: string
    cell: string
  }
> = {
  compact: {
    head: 'h-8 px-2 py-1 text-[11px]',
    cell: 'px-2 py-1 text-xs',
  },
  normal: {
    head: 'h-10 px-2.5 py-2 text-xs',
    cell: 'px-2.5 py-2 text-sm',
  },
  relaxed: {
    head: 'h-12 px-3 py-3 text-xs',
    cell: 'px-3 py-3.5 text-sm',
  },
}

const ALIGN_CLASSES: Record<NonNullable<EnhancedColumnMeta['align']>, string> = {
  left: 'text-left',
  center: 'text-center',
  right: 'text-right',
}

export interface EnhancedDataTableProps<TData extends RowData> {
  /** Stable identifier for localStorage layout & density persistence */
  tableId: string
  data: TData[]
  columns: EnhancedColumnDef<TData>[]
  getRowId?: (originalRow: TData, index: number) => string
  defaultDensity?: TableDensity
  defaultColumnSizing?: ColumnSizingState
  defaultColumnVisibility?: ColumnVisibilityState
  /** Optional external preferences hook instance when sharing state with preset controls */
  preferences?: UseTablePreferencesResult
  /** Optional controlled columnVisibility (overrides internal persistence slice when provided) */
  columnVisibility?: ColumnVisibilityState
  onColumnVisibilityChange?: OnChangeFn<ColumnVisibilityState>
  /** Optional controlled density */
  density?: TableDensity
  onDensityChange?: (density: TableDensity) => void
  /** Optional row selection state */
  enableRowSelection?: boolean | ((row: Row<EnhancedTableFeatures, TData>) => boolean)
  rowSelection?: RowSelectionState
  onRowSelectionChange?: OnChangeFn<RowSelectionState>
  onRowClick?: (row: TData) => void
  getRowClassName?: (row: TData) => string | undefined
  emptyState?: ReactNode
  showToolbar?: boolean
  toolbarLeft?: ReactNode
  toolbarRight?: ReactNode
  className?: string
  tableClassName?: string
  tableContainerClassName?: string
}

export function EnhancedDataTable<TData extends RowData>({
  tableId,
  data,
  columns,
  getRowId,
  defaultDensity = 'normal',
  defaultColumnSizing,
  defaultColumnVisibility,
  preferences: externalPreferences,
  columnVisibility: controlledVisibility,
  onColumnVisibilityChange: controlledVisibilityChange,
  density: controlledDensity,
  onDensityChange: controlledDensityChange,
  enableRowSelection = false,
  rowSelection,
  onRowSelectionChange,
  onRowClick,
  getRowClassName,
  emptyState,
  showToolbar = true,
  toolbarLeft,
  toolbarRight,
  className,
  tableClassName,
  tableContainerClassName,
}: EnhancedDataTableProps<TData>) {
  const { t } = useI18n()

  const internalPreferences = useTablePreferences({
    tableId,
    defaultDensity,
    defaultColumnSizing,
    defaultColumnVisibility,
    persist: !externalPreferences,
  })
  const prefs = externalPreferences ?? internalPreferences

  const activeDensity = controlledDensity ?? prefs.density
  const setActiveDensity = controlledDensityChange ?? prefs.setDensity
  const activeVisibility = controlledVisibility ?? prefs.columnVisibility
  const handleVisibilityChange = controlledVisibilityChange ?? prefs.setColumnVisibility

  const table = useTable(
    {
      features: enhancedTableFeatures,
      data,
      columns,
      getRowId,
      columnResizeMode: 'onChange',
      enableColumnResizing: true,
      enableRowSelection,
      defaultColumn: {
        minSize: 64,
        maxSize: 640,
        size: 140,
      },
      state: {
        columnSizing: prefs.columnSizing,
        columnVisibility: activeVisibility,
        ...(rowSelection !== undefined ? { rowSelection } : {}),
      },
      onColumnSizingChange: prefs.setColumnSizing,
      onColumnVisibilityChange: handleVisibilityChange,
      ...(onRowSelectionChange ? { onRowSelectionChange } : {}),
    },
    (state) => ({
      columnSizing: state.columnSizing,
      columnResizing: state.columnResizing,
      columnVisibility: state.columnVisibility,
      rowSelection: state.rowSelection,
    })
  )

  const headerGroups = table.getHeaderGroups()
  const rows = table.getRowModel().rows
  const leafColumns = table.getAllLeafColumns()
  const hideableColumns = leafColumns.filter((col) => col.getCanHide())
  const visibleColumnCount = Math.max(1, table.getVisibleLeafColumns().length)
  const isResizing = Boolean(table.state.columnResizing.isResizingColumn)
  const totalWidth = table.getTotalSize()

  const columnSizeVars = useMemo(() => {
    const vars: Record<string, string> = {}
    for (const header of table.getFlatHeaders()) {
      vars[`--header-${header.id}-size`] = `${header.getSize()}px`
      vars[`--col-${header.column.id}-size`] = `${header.column.getSize()}px`
    }
    return vars
    // Recalculate whenever sizing, visibility, or column definitions change
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [table.state.columnSizing, table.state.columnVisibility, columns])

  const densityStyle = DENSITY_CLASSES[activeDensity]

  const densityOptions: Array<{ value: TableDensity; label: string }> = [
    { value: 'compact', label: t('Compact', '紧凑') },
    { value: 'normal', label: t('Normal', '标准') },
    { value: 'relaxed', label: t('Relaxed', '宽松') },
  ]

  return (
    <div
      data-slot="enhanced-table-root"
      data-table-id={tableId}
      data-density={activeDensity}
      className={cn('group/table space-y-2.5', className)}
    >
      {showToolbar && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-2">{toolbarLeft}</div>

          <div className="flex flex-wrap items-center gap-1.5">
            {toolbarRight}

            <div
              role="group"
              aria-label={t('Row density', '行间距密度')}
              className="inline-flex items-center gap-0.5 rounded-md border bg-muted/30 p-0.5"
            >
              <Rows3 className="mx-1.5 size-3.5 text-muted-foreground" aria-hidden="true" />
              {densityOptions.map((option) => {
                const selected = activeDensity === option.value
                return (
                  <Button
                    key={option.value}
                    type="button"
                    size="xs"
                    variant={selected ? 'secondary' : 'ghost'}
                    aria-pressed={selected}
                    data-density-option={option.value}
                    onClick={() => setActiveDensity(option.value)}
                    className="h-6 px-2 text-[11px]"
                  >
                    {option.label}
                  </Button>
                )
              })}
            </div>

            {hideableColumns.length > 0 && (
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button type="button" size="xs" variant="outline" className="gap-1.5" />
                  }
                >
                  <Columns3 className="size-3.5 text-muted-foreground" />
                  <span>{t('Columns', '显示列')}</span>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="min-w-44">
                  <DropdownMenuGroup>
                    <DropdownMenuLabel>{t('Toggle columns', '显示 / 隐藏列')}</DropdownMenuLabel>
                    <DropdownMenuSeparator />
                    {hideableColumns.map((column) => {
                      const label = column.columnDef.meta?.label ?? column.id
                      return (
                        <DropdownMenuCheckboxItem
                          key={column.id}
                          checked={column.getIsVisible()}
                          onCheckedChange={(checked) =>
                            column.toggleVisibility(Boolean(checked))
                          }
                        >
                          {label}
                        </DropdownMenuCheckboxItem>
                      )
                    })}
                  </DropdownMenuGroup>
                  {defaultColumnVisibility && (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        onClick={() => {
                          if (controlledVisibilityChange) {
                            controlledVisibilityChange({ ...defaultColumnVisibility })
                          } else {
                            prefs.resetColumnVisibility()
                          }
                        }}
                      >
                        <RotateCcw className="size-3.5" />
                        <span>{t('Reset visible columns', '恢复默认显示列')}</span>
                      </DropdownMenuItem>
                    </>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            )}

            {prefs.hasCustomSizing && (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={prefs.resetColumnSizing}
                title={t('Reset column widths', '重置列宽为默认值')}
                className="gap-1 text-muted-foreground hover:text-foreground"
              >
                <RotateCcw className="size-3" />
                <span>{t('Reset widths', '重置列宽')}</span>
              </Button>
            )}
          </div>
        </div>
      )}

      <div
        className={cn(
          'overflow-x-hidden rounded-lg border bg-card',
          tableContainerClassName ?? 'overflow-hidden'
        )}
      >
        <Table
          style={{
            ...columnSizeVars,
            width: `${totalWidth}px`,
            minWidth: '100%',
          }}
          className={cn(
            'table-fixed',
            isResizing && 'select-none',
            tableClassName
          )}
        >
          <TableHeader>
            {headerGroups.map((headerGroup) => (
              <TableRow key={headerGroup.id}>
                {headerGroup.headers.map((header) => {
                  const meta = header.column.columnDef.meta
                  const alignClass = meta?.align ? ALIGN_CLASSES[meta.align] : ''
                  const canResize = header.column.getCanResize()
                  const columnResizing = header.column.getIsResizing()
                  return (
                    <TableHead
                      key={header.id}
                      data-column-id={header.column.id}
                      colSpan={header.colSpan}
                      style={{
                        width: `var(--header-${header.id}-size)`,
                      }}
                      className={cn(
                        'relative overflow-hidden bg-muted/25 select-none',
                        densityStyle.head,
                        alignClass,
                        meta?.headerClassName
                      )}
                    >
                      {header.isPlaceholder ? null : (
                        <div
                          className={cn(
                            'flex w-full items-center gap-1 overflow-hidden',
                            meta?.align === 'right' && 'justify-end',
                            meta?.align === 'center' && 'justify-center'
                          )}
                        >
                          <table.FlexRender header={header} />
                        </div>
                      )}

                      {canResize && (
                        <div
                          role="separator"
                          aria-orientation="vertical"
                          aria-label={t(
                            `Resize ${meta?.label ?? header.column.id} column`,
                            `拖拽调整 ${meta?.label ?? header.column.id} 列宽`
                          )}
                          title={t(
                            'Drag to resize · double-click to reset',
                            '拖拽调整列宽 · 双击恢复默认'
                          )}
                          onDoubleClick={() => header.column.resetSize()}
                          onMouseDown={header.getResizeHandler()}
                          onTouchStart={header.getResizeHandler()}
                          onClick={(event) => event.stopPropagation()}
                          data-column-resizer={header.column.id}
                          className="group/resizer absolute top-0 right-0 z-10 flex h-full w-2.5 touch-none cursor-col-resize items-center justify-center select-none"
                        >
                          <span
                            className={cn(
                              'w-0.5 rounded-full transition-all',
                              columnResizing
                                ? 'h-full bg-primary'
                                : 'h-4 bg-border/80 group-hover/resizer:h-6 group-hover/resizer:bg-primary/80'
                            )}
                          />
                        </div>
                      )}
                    </TableHead>
                  )
                })}
              </TableRow>
            ))}
          </TableHeader>

          <TableBody>
            {rows.length > 0 ? (
              rows.map((row) => (
                <TableRow
                  key={row.id}
                  data-row-id={row.id}
                  onClick={onRowClick ? () => onRowClick(row.original) : undefined}
                  className={cn(
                    onRowClick && 'cursor-pointer',
                    getRowClassName?.(row.original)
                  )}
                >
                  {row.getVisibleCells().map((cell) => {
                    const meta = cell.column.columnDef.meta
                    const alignClass = meta?.align ? ALIGN_CLASSES[meta.align] : ''
                    return (
                      <TableCell
                        key={cell.id}
                        data-column-id={cell.column.id}
                        style={{
                          width: `var(--col-${cell.column.id}-size)`,
                        }}
                        className={cn(
                          'overflow-hidden',
                          densityStyle.cell,
                          alignClass,
                          meta?.cellClassName
                        )}
                      >
                        <table.FlexRender cell={cell} />
                      </TableCell>
                    )
                  })}
                </TableRow>
              ))
            ) : (
              <TableRow>
                <TableCell
                  colSpan={visibleColumnCount}
                  className="h-24 text-center text-muted-foreground"
                >
                  {emptyState ?? t('No records found.', '暂无记录')}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>
    </div>
  )
}
