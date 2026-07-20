import { app } from 'electron';
import en from '../src/i18n/en';
import zh from '../src/i18n/zh';

type TKey = keyof typeof en;

const translations: Record<string, Record<TKey, string>> = { en, zh };

function getLocale(): string {
  const locale = app.getLocale();
  return locale.startsWith('zh') ? 'zh' : 'en';
}

export function t(key: TKey): string {
  const locale = getLocale();
  return translations[locale]?.[key] ?? en[key] ?? key;
}
