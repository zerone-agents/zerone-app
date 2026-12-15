import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { SessionExportMenu } from '../../components/chat/SessionExportMenu';
import { I18nContext } from '../../components/layout/I18nProvider';
import { TooltipProvider } from '../../components/ui/tooltip';
import { Toaster } from '../../components/ui/toast';
import { translate, type Locale } from '../../i18n';

function App() {
  const [sessionId, setSessionId] = useState('A');
  const [locale, setLocale] = useState<Locale>('en');
  return <I18nContext.Provider value={{ locale, setLocale, t: (key, params) => translate(locale, key, params) }}>
    <TooltipProvider>
      <nav>
        <button onClick={() => setLocale('en')}>English</button>
        <button onClick={() => setLocale('zh')}>中文</button>
        <button onClick={() => setSessionId('A')}>Open A</button>
        <button onClick={() => setSessionId('B')}>Open B</button>
      </nav>
      <p data-testid="session">{sessionId}</p>
      <SessionExportMenu key={sessionId} sessionId={sessionId} />
      <Toaster />
    </TooltipProvider>
  </I18nContext.Provider>;
}

createRoot(document.getElementById('root')!).render(<App />);
