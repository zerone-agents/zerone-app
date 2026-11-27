import { createRoot } from 'react-dom/client';
import { LegacyArchivePanel } from '../../components/chat/LegacyArchivePanel';
import { I18nContext } from '../../components/layout/I18nProvider';
import { translate, type Locale } from '../../i18n';
const locale: Locale = new URLSearchParams(location.search).get('locale') === 'en' ? 'en' : 'zh';
let calls = 0;
window.fetch = async () => {
  calls++;
  return Response.json({items:[{id:'old',sources:[],kind:'message',blocks:['这段旧记录不进入模型上下文。\n<script>alert("must remain text")</script>']}],total:1,nextOffset:null});
};
Reflect.set(window,'archiveFixture',{calls:()=>calls});
createRoot(document.getElementById('root')!).render(<I18nContext.Provider value={{locale,setLocale:()=>{},t:(key,params)=>translate(locale,key,params)}}>
  <main className="mx-auto max-w-4xl p-8"><LegacyArchivePanel sessionId="fixture" /></main>
</I18nContext.Provider>);
