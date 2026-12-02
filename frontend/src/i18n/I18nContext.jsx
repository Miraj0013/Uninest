import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import bn from './bn.js'
import en from './en.js'

/**
 * English / Bangla, like Codeforces' English / Russian switch.
 * - t('key', { name: 'Ada', count: 3 }) fills {name} and {count}; `count === 1` picks 'key_one' when it exists.
 * - Missing Bangla text falls back to English, and missing English to the key itself.
 * - In Bangla, numbers are written with Bangla digits (১২৩).
 * The choice is a per-browser convenience (localStorage), never part of the account.
 */
export const LANGUAGES = [
  { code: 'en', label: 'English', short: 'EN' },
  { code: 'bn', label: 'বাংলা', short: 'বাং' },
]
const DICTIONARIES = { en, bn }
const KEY = 'uninest-lang'
const BANGLA_DIGITS = ['০', '১', '২', '৩', '৪', '৫', '৬', '৭', '৮', '৯']

export function readLanguage() {
  try {
    const saved = localStorage.getItem(KEY)
    return saved === 'bn' ? 'bn' : 'en'
  } catch {
    return 'en'
  }
}

export function localDigits(value, lang) {
  return lang === 'bn' ? String(value).replace(/[0-9]/g, (d) => BANGLA_DIGITS[d]) : String(value)
}

export function translate(lang, key, vars = {}) {
  const dictionary = DICTIONARIES[lang] ?? en
  const pick = (dict) => (vars.count === 1 && dict[`${key}_one`] !== undefined ? dict[`${key}_one`] : dict[key])
  const text = pick(dictionary) ?? pick(en) ?? key
  return text.replace(/\{(\w+)\}/g, (match, name) => {
    if (!(name in vars)) return match
    const value = vars[name]
    return typeof value === 'number' ? localDigits(value, lang) : String(value ?? '')
  })
}

const I18nContext = createContext({ lang: 'en', setLang: () => {}, t: (key, vars) => translate('en', key, vars), num: (v) => String(v) })

export function I18nProvider({ children }) {
  const [lang, setLangState] = useState(readLanguage)

  useEffect(() => {
    document.documentElement.lang = lang
  }, [lang])

  const setLang = useCallback((next) => {
    const value = next === 'bn' ? 'bn' : 'en'
    try {
      localStorage.setItem(KEY, value)
    } catch {
      // not remembered, still switched for this page
    }
    setLangState(value)
  }, [])

  const value = useMemo(() => ({
    lang,
    setLang,
    t: (key, vars) => translate(lang, key, vars),
    num: (v) => localDigits(v, lang),
  }), [lang, setLang])
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>
}

export const useI18n = () => useContext(I18nContext)
