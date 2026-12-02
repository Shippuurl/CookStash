import { useCallback, useEffect, type ReactNode } from 'react'
import i18n from 'i18next'
import { I18nextProvider, initReactI18next, useTranslation } from 'react-i18next'
import { Globe } from 'lucide-react'
import { Button } from '@/components/ui/button'
import en from '@/locales/en.json'
import zh from '@/locales/zh.json'

export type AppLang = 'en' | 'zh'

const LANG_KEY = 'cookstash_lang'

function readInitialLang(): AppLang {
  try {
    const saved = localStorage.getItem(LANG_KEY)
    if (saved === 'en' || saved === 'zh') return saved
  } catch {
    /* ignore storage errors */
  }
  return 'en'
}

if (!i18n.isInitialized) {
  void i18n.use(initReactI18next).init({
    resources: {
      en: { translation: en },
      zh: { translation: zh },
    },
    lng: readInitialLang(),
    fallbackLng: 'en',
    interpolation: { escapeValue: false },
  })
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const { i18n: instance } = useTranslation()
  const lang: AppLang = instance.language.startsWith('zh') ? 'zh' : 'en'

  useEffect(() => {
    document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN'
    document.documentElement.setAttribute('translate', 'no')
    document.documentElement.classList.add('notranslate')
    document.title = lang === 'en' ? 'CookStash' : '电子料理'
  }, [lang])

  return <I18nextProvider i18n={i18n}>{children}</I18nextProvider>
}

export function useI18n() {
  const { t: i18nT, i18n: instance } = useTranslation()
  const lang: AppLang = instance.language.startsWith('zh') ? 'zh' : 'en'

  const setLang = useCallback(
    (next: AppLang) => {
      try {
        localStorage.setItem(LANG_KEY, next)
      } catch {
        /* ignore */
      }
      void instance.changeLanguage(next)
    },
    [instance]
  )

  const toggleLang = useCallback(() => {
    setLang(lang === 'en' ? 'zh' : 'en')
  }, [lang, setLang])

  const t = useCallback((enText: string, zhText: string) => (lang === 'en' ? enText : zhText), [lang])

  return { lang, setLang, toggleLang, t, tr: i18nT }
}

export function LanguageToggle({ className }: { className?: string }) {
  const { lang, toggleLang } = useI18n()
  return (
    <Button
      type="button"
      variant="outline"
      size="xs"
      translate="no"
      className={`notranslate ${className ?? ''}`}
      onClick={toggleLang}
      title={lang === 'en' ? 'Switch to 中文' : 'Switch to English'}
    >
      <Globe className="size-3.5" />
      <span>{lang === 'en' ? '中文' : 'EN'}</span>
    </Button>
  )
}
