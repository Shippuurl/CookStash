import { useEffect, useState } from 'react'
import { Monitor, Moon, Sun } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useI18n } from '@/lib/i18n'

export type ThemeMode = 'light' | 'dark' | 'system'

const THEME_KEY = 'cookstash_theme'

export function getStoredTheme(): ThemeMode {
  try {
    const v = localStorage.getItem(THEME_KEY)
    if (v === 'light' || v === 'dark' || v === 'system') return v
  } catch {
    // ignore
  }
  return 'system'
}

export function applyTheme(mode: ThemeMode) {
  const prefersDark =
    typeof window !== 'undefined' &&
    window.matchMedia('(prefers-color-scheme: dark)').matches
  const isDark = mode === 'dark' || (mode === 'system' && prefersDark)
  document.documentElement.classList.toggle('dark', isDark)
}

export function cycleThemeMode(current: ThemeMode): ThemeMode {
  if (current === 'light') return 'dark'
  if (current === 'dark') return 'system'
  return 'light'
}

export function useTheme() {
  const [mode, setMode] = useState<ThemeMode>(() => getStoredTheme())

  useEffect(() => {
    applyTheme(mode)
    try {
      localStorage.setItem(THEME_KEY, mode)
    } catch {
      // ignore
    }
    if (mode !== 'system') return
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = () => applyTheme('system')
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [mode])

  const cycle = () => setMode((prev) => cycleThemeMode(prev))
  return { mode, setMode, cycle }
}

export function ThemeToggle({ className = '' }: { className?: string }) {
  const { mode, cycle } = useTheme()
  const { t } = useI18n()
  const Icon = mode === 'dark' ? Moon : mode === 'light' ? Sun : Monitor
  const label =
    mode === 'dark'
      ? t('Theme: Dark (click to switch)', '主题：深色（点击切换）')
      : mode === 'light'
        ? t('Theme: Light (click to switch)', '主题：浅色（点击切换）')
        : t('Theme: System (click to switch)', '主题：跟随系统（点击切换）')

  return (
    <Button
      type="button"
      variant="outline"
      size="icon-xs"
      onClick={cycle}
      title={label}
      aria-label={label}
      className={`size-7 ${className}`}
    >
      <Icon className="size-3.5" />
    </Button>
  )
}
