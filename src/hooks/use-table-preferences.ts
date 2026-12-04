import { useCallback, useEffect, useState } from 'react'
import {
  columnResizingFeature,
  columnSizingFeature,
  columnVisibilityFeature,
  rowSelectionFeature,
  tableFeatures,
  type ColumnSizingState,
  type ColumnVisibilityState,
  type Updater,
} from '@tanstack/react-table'

export interface EnhancedColumnMeta {
  /** Human-readable label shown inside the column visibility dropdown */
  label?: string
  /** Optional cell horizontal alignment */
  align?: 'left' | 'center' | 'right'
  /** Extra utility classes appended to header cell */
  headerClassName?: string
  /** Extra utility classes appended to body cells */
  cellClassName?: string
}

export const enhancedTableFeatures = tableFeatures({
  columnSizingFeature,
  columnResizingFeature,
  columnVisibilityFeature,
  rowSelectionFeature,
  columnMeta: {} as EnhancedColumnMeta,
})

export type EnhancedTableFeatures = typeof enhancedTableFeatures

export type TableDensity = 'compact' | 'normal' | 'relaxed'

export interface TablePreferences {
  density: TableDensity
  columnSizing: ColumnSizingState
  columnVisibility: ColumnVisibilityState
}

export interface UseTablePreferencesOptions {
  tableId: string
  defaultDensity?: TableDensity
  defaultColumnSizing?: ColumnSizingState
  defaultColumnVisibility?: ColumnVisibilityState
  persist?: boolean
}

export type UseTablePreferencesResult = ReturnType<typeof useTablePreferences>

const STORAGE_KEY_PREFIX = 'cookstash.table.v1.'

function isTableDensity(value: unknown): value is TableDensity {
  return value === 'compact' || value === 'normal' || value === 'relaxed'
}

function sanitizeColumnSizing(value: unknown): ColumnSizingState {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const next: ColumnSizingState = {}
  for (const [key, size] of Object.entries(value)) {
    if (typeof size === 'number' && Number.isFinite(size) && size > 0) {
      next[key] = Math.round(size)
    }
  }
  return next
}

function sanitizeColumnVisibility(value: unknown): ColumnVisibilityState {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const next: ColumnVisibilityState = {}
  for (const [key, visible] of Object.entries(value)) {
    if (typeof visible === 'boolean') {
      next[key] = visible
    }
  }
  return next
}

function resolveUpdater<T>(updater: Updater<T>, prev: T): T {
  return typeof updater === 'function' ? (updater as (old: T) => T)(prev) : updater
}

function readStoredTablePreferences(
  tableId: string,
  defaults: TablePreferences
): TablePreferences {
  if (typeof window === 'undefined') return defaults
  try {
    const raw = window.localStorage.getItem(`${STORAGE_KEY_PREFIX}${tableId}`)
    if (!raw) return defaults
    const parsed = JSON.parse(raw) as Partial<TablePreferences> | null
    if (!parsed || typeof parsed !== 'object') return defaults
    return {
      density: isTableDensity(parsed.density) ? parsed.density : defaults.density,
      columnSizing: {
        ...defaults.columnSizing,
        ...sanitizeColumnSizing(parsed.columnSizing),
      },
      columnVisibility: {
        ...defaults.columnVisibility,
        ...sanitizeColumnVisibility(parsed.columnVisibility),
      },
    }
  } catch {
    return defaults
  }
}

function writeStoredTablePreferences(tableId: string, prefs: TablePreferences): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(`${STORAGE_KEY_PREFIX}${tableId}`, JSON.stringify(prefs))
  } catch {
    // Ignore storage quota / privacy mode write errors
  }
}

export function useTablePreferences({
  tableId,
  defaultDensity = 'normal',
  defaultColumnSizing = {},
  defaultColumnVisibility = {},
  persist = true,
}: UseTablePreferencesOptions) {
  const [prefs, setPrefs] = useState<TablePreferences>(() =>
    persist
      ? readStoredTablePreferences(tableId, {
          density: defaultDensity,
          columnSizing: defaultColumnSizing,
          columnVisibility: defaultColumnVisibility,
        })
      : {
          density: defaultDensity,
          columnSizing: defaultColumnSizing,
          columnVisibility: defaultColumnVisibility,
        }
  )

  useEffect(() => {
    if (!persist) return
    writeStoredTablePreferences(tableId, prefs)
  }, [persist, tableId, prefs])

  const setDensity = useCallback((density: TableDensity) => {
    setPrefs((prev) => (prev.density === density ? prev : { ...prev, density }))
  }, [])

  const setColumnSizing = useCallback((updater: Updater<ColumnSizingState>) => {
    setPrefs((prev) => ({
      ...prev,
      columnSizing: resolveUpdater(updater, prev.columnSizing),
    }))
  }, [])

  const setColumnVisibility = useCallback((updater: Updater<ColumnVisibilityState>) => {
    setPrefs((prev) => ({
      ...prev,
      columnVisibility: resolveUpdater(updater, prev.columnVisibility),
    }))
  }, [])

  const resetColumnSizing = useCallback(() => {
    setPrefs((prev) => ({
      ...prev,
      columnSizing: { ...defaultColumnSizing },
    }))
  }, [defaultColumnSizing])

  const resetColumnVisibility = useCallback(() => {
    setPrefs((prev) => ({
      ...prev,
      columnVisibility: { ...defaultColumnVisibility },
    }))
  }, [defaultColumnVisibility])

  const resetAllPreferences = useCallback(() => {
    setPrefs({
      density: defaultDensity,
      columnSizing: { ...defaultColumnSizing },
      columnVisibility: { ...defaultColumnVisibility },
    })
  }, [defaultDensity, defaultColumnSizing, defaultColumnVisibility])

  const hasCustomSizing =
    Object.keys(prefs.columnSizing).length !== Object.keys(defaultColumnSizing).length ||
    Object.entries(prefs.columnSizing).some(
      ([key, size]) => defaultColumnSizing[key] !== size
    )

  return {
    density: prefs.density,
    columnSizing: prefs.columnSizing,
    columnVisibility: prefs.columnVisibility,
    hasCustomSizing,
    setDensity,
    setColumnSizing,
    setColumnVisibility,
    resetColumnSizing,
    resetColumnVisibility,
    resetAllPreferences,
  }
}
