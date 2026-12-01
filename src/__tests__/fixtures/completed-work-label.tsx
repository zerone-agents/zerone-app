import { createRoot } from 'react-dom/client';
import { StickToBottom } from 'use-stick-to-bottom';
import { StreamingMessage } from '../../components/chat/StreamingMessage';
import { I18nContext } from '../../components/layout/I18nProvider';
import { translate, type Locale } from '../../i18n';

const locale: Locale = new URLSearchParams(location.search).get('locale') === 'zh' ? 'zh' : 'en';
createRoot(document.getElementById('root')!).render(
  <I18nContext.Provider value={{ locale, setLocale: () => {}, t: (key, params) => translate(locale, key, params) }}>
    <StickToBottom><StickToBottom.Content>
      <div id="unknown"><StreamingMessage isStreaming={false} showActions={false} pinContent
        streamingBlocks={[{id:'detail',type:'warning',content:'historical process detail'}, {id:'answer',type:'text',content:'Final answer'}]} /></div>
      <div id="timed"><StreamingMessage isStreaming={false} durationMs={5000} showActions={false} pinContent
        streamingBlocks={[{id:'answer',type:'text',content:'Timed answer'}]} /></div>
      <div id="plain"><StreamingMessage isStreaming={false} showActions={false} pinContent
        streamingBlocks={[{id:'answer',type:'text',content:'Plain answer'}]} /></div>
      <div id="zero"><StreamingMessage isStreaming={false} durationMs={0} showActions={false} pinContent
        streamingBlocks={[{id:'answer',type:'text',content:'Immediate answer'}]} /></div>
    <div id="stream"><StreamingMessage isStreaming={true} showActions={false} pinContent
        streamingBlocks={[{id:'answer',type:'text',content:'Streaming answer'}]} /></div>
      <div id="original"><StreamingMessage isStreaming={false} showActions={false} pinContent workProcessBlocksEnabled={false}
        streamingBlocks={[{id:'answer',type:'text',content:'Original display'}]} /></div>
    </StickToBottom.Content></StickToBottom>
  </I18nContext.Provider>,
);
