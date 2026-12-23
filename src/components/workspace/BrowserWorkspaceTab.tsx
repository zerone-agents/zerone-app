'use client';

import {
  useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState,
} from 'react';
import { SpeakerHigh, SpeakerSlash } from '@phosphor-icons/react';
import {
  ArrowClockwise, ArrowLeft, ArrowRight, ArrowSquareOut, DotsThree, Globe,
  LinkSimple, Lock, Minus, Plus, WarningCircle, X,
} from '@/components/ui/icon';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useTranslation } from '@/hooks/useTranslation';
import { useBrowserViewport } from '@/hooks/useBrowserViewport';
import type { RightWorkspaceController } from '@/hooks/useRightWorkspace';
import { translate, type TranslationKey } from '@/i18n';
import type { BrowserCommand, BrowserEvent, BrowserFailure, BrowserPage } from '@/lib/workspace/browser-api';
import { MAX_BROWSER_URL_LENGTH, normalizeBrowserUrl } from '@/lib/workspace/browser-url';
import type { WorkspaceTabFor } from '@/lib/workspace/types';
import { openExternal } from '@/lib/shell';

interface BrowserProps {
  tab: WorkspaceTabFor<'browser'>;
  controller: RightWorkspaceController;
  active: boolean;
  sessionId: string;
  directory: string;
}

const failures: Record<BrowserFailure, TranslationKey> = {
  blocked: 'workspace.browserBlocked',
  load: 'workspace.browserLoad',
  crash: 'workspace.browserCrash',
};
const tool = 'size-7 text-muted-foreground @min-[440px]:size-[29px] [&_svg]:size-[17px]';
const menuItem = 'h-8 w-full justify-start gap-2.5 px-2 text-[13px] font-normal';

export function BrowserWorkspaceTab({ tab, controller, active, sessionId, directory }: BrowserProps) {
  const { locale } = useTranslation();
  const t = (key: TranslationKey, params?: Record<string, string | number>) => translate(locale, key, params);
  const api = typeof window === 'undefined' ? undefined : window.electronAPI?.browser;
  const tabId = tab.id;
  const target = useMemo(() => ({ sessionId, tabId }), [sessionId, tabId]);
  const initialUrl = tab.state.initialUrl;
  const toolbar = useRef<HTMLDivElement>(null);
  const address = useRef<HTMLInputElement>(null);
  const descriptionId = useId();
  const [page, setPage] = useState<BrowserPage>();
  const [draft, setDraft] = useState<string | null>(null);
  const [notice, setNotice] = useState<TranslationKey | null>(null);
  const [menu, setMenu] = useState(false);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const url = page?.url ?? initialUrl ?? '';
  const error = page?.error;
  const zoom = page?.zoom ?? 100;
  const command = (type: Exclude<BrowserCommand['type'], 'mount' | 'bounds' | 'navigate'>) => {
    if (active) api?.send(target, { type });
  };
  const focusAddress = () => {
    address.current?.focus();
    address.current?.select();
  };
  const showNotice = (message: TranslationKey) => {
    clearTimeout(noticeTimer.current);
    setNotice(message);
    noticeTimer.current = setTimeout(() => setNotice(null), 2800);
  };
  useEffect(() => () => clearTimeout(noticeTimer.current), []);

  const receive = useEffectEvent((event: BrowserEvent) => {
    if (controller.sessionId !== sessionId || event.sessionId !== sessionId || event.tabId !== tabId) return;
    if (event.type === 'state') {
      setPage(event.page);
      if (event.page.title !== tab.state.pageTitle) controller.setBrowserTitle(tabId, event.page.title);
      return;
    }
    if (!active) return;
    switch (event.type) {
      case 'openTab': controller.createTab('browser', { url: event.url }); break;
      case 'address': focusAddress(); break;
      case 'close': controller.requestCloseTab(tabId); break;
      case 'toggle': controller.toggleWorkspace(); break;
      case 'blocked': showNotice('workspace.browserBlocked'); break;
    }
  });

  useLayoutEffect(() => api?.onEvent(event => receive(event)), [api, target]);
  useLayoutEffect(() => {
    if (!active || !api) return;
    api.send(target, { type: 'mount', directory, initialUrl });
  }, [active, api, target, directory, initialUrl]);

  const { surface, placeholder } = useBrowserViewport(api, target, active && !error);
  useEffect(() => {
    if (!active || !address.current || url || error) return;
    const frame = requestAnimationFrame(() => {
      if (!document.activeElement?.closest('[role="tab"],[role="dialog"],[role="menu"],textarea,[contenteditable="true"]')) {
        focusAddress();
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [active, url, error]);

  const closeTab = useEffectEvent(() => {
    if (controller.sessionId === sessionId) controller.requestCloseTab(tabId);
  });
  useEffect(() => {
    if (!active || !api) return;
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || (!event.metaKey && !event.ctrlKey) || event.altKey || event.shiftKey
        || document.body.style.pointerEvents === 'none') return;
      const key = event.key.toLowerCase();
      if (key === 'l') {
        event.preventDefault();
        focusAddress();
      } else if (key === 'w' && event.target instanceof Node && toolbar.current?.contains(event.target)) {
        event.preventDefault();
        closeTab();
      } else if (key === 'r') {
        event.preventDefault();
        if (url) api.send(target, { type: 'reload' });
      }
    };
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, [active, api, target, url]);

  const submit = () => {
    const value = normalizeBrowserUrl(draft ?? url);
    if (!value) {
      showNotice('workspace.browserInvalid');
      focusAddress();
      return;
    }
    setNotice(null);
    if (!api) {
      void openExternal(value).catch(() => showNotice('workspace.browserBlocked'));
      return;
    }
    setDraft(null);
    address.current?.blur();
    api.send(target, { type: 'navigate', url: value });
  };

  const copy = async () => {
    setMenu(false);
    try {
      await navigator.clipboard.writeText(url);
      showNotice('workspace.browserCopied');
    } catch {
      showNotice('workspace.browserCopyFailed');
    }
  };

  const external = () => {
    setMenu(false);
    command('external');
  };
  const refreshLabel = t(page?.loading ? 'workspace.browserStop' : 'workspace.browserReload');
  const title = t(error ? 'workspace.browserError' : 'workspace.browserEmptyTitle');

  return (
    <section data-browser-tab aria-label={t('workspace.browser')} className="@container flex h-full min-h-0 min-w-0 flex-1 flex-col">
      <div ref={toolbar} className="relative flex h-11 shrink-0 items-center gap-px border-b border-border/40 px-1.5 @min-[440px]:gap-0.5 @min-[440px]:px-2">
        {api && <>
          <Button type="button" size="icon-sm" variant="ghost" className={tool} disabled={!page?.canGoBack}
            aria-label={t('workspace.browserBack')} title={t('workspace.browserBack')} onClick={() => command('back')}>
            <ArrowLeft />
          </Button>
          <Button type="button" size="icon-sm" variant="ghost" className={tool} disabled={!page?.canGoForward}
            aria-label={t('workspace.browserForward')} title={t('workspace.browserForward')} onClick={() => command('forward')}>
            <ArrowRight />
          </Button>
          <Button type="button" size="icon-sm" variant="ghost" className={tool} disabled={!url}
            aria-label={refreshLabel} title={refreshLabel} onClick={() => command(page?.loading ? 'stop' : 'reload')}>
            {page?.loading ? <X /> : <ArrowClockwise />}
          </Button>
        </>}
        <form className="mx-1 flex h-[30px] min-w-0 flex-1 items-center gap-2 rounded-lg border border-input bg-card/70 px-2 shadow-xs focus-within:border-primary/70 focus-within:ring-2 focus-within:ring-primary/15"
          onSubmit={event => { event.preventDefault(); submit(); }}>
          <span className="hidden shrink-0 text-muted-foreground @min-[440px]:block" aria-hidden>
            {page?.url.startsWith('https:') && !page.loading && draft === null && !error ? <Lock size={15} /> : <Globe size={15} />}
          </span>
          <input ref={address} inputMode="url" autoCorrect="off" autoComplete="off" autoCapitalize="off" spellCheck={false}
            maxLength={MAX_BROWSER_URL_LENGTH} aria-label={t('workspace.browserAddress')} placeholder={t('workspace.browserPlaceholder')}
            className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-muted-foreground"
            value={draft ?? url} onChange={event => { setDraft(event.target.value); setNotice(null); }}
            onFocus={event => event.target.select()}
            onBlur={event => {
              if (api && event.relatedTarget?.getAttribute('type') !== 'submit') setDraft(null);
              event.target.scrollLeft = 0;
            }}
            onKeyDown={event => {
              if (event.key === 'Escape') { setDraft(null); event.currentTarget.blur(); }
            }} />
          {(!api || !!draft?.trim()) && (
            <Button type="submit" variant="ghost" size="icon-xs" className="-mr-1 text-primary"
              onMouseDown={event => event.preventDefault()} disabled={!(draft ?? url).trim()}
              aria-label={t(api ? 'workspace.browserGo' : 'workspace.browserExternal')}
              title={t(api ? 'workspace.browserGo' : 'workspace.browserExternal')}>
              {api ? <ArrowRight /> : <ArrowSquareOut />}
            </Button>
          )}
        </form>
        {api && <>
          <Button type="button" variant="ghost" size="icon-sm" className={tool + ' hidden @min-[440px]:inline-flex'}
            disabled={!url} aria-label={t('workspace.browserExternal')} title={t('workspace.browserExternal')} onClick={external}>
            <ArrowSquareOut />
          </Button>
          <Popover open={active && menu} onOpenChange={setMenu} modal>
            <PopoverTrigger asChild>
              <Button type="button" variant="ghost" size="icon-sm" className={tool + ' aria-expanded:bg-primary/10 aria-expanded:text-primary'}
                aria-label={t('workspace.browserMore')} title={t('workspace.browserMore')}>
                <DotsThree />
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-56 rounded-xl p-1.5 shadow-lg" aria-label={t('workspace.browserMore')}>
              <div className="flex items-center pl-2 text-[13px]">
                <span className="mr-auto">{t('workspace.browserZoom')}</span>
                <Button variant="ghost" size="icon-sm" disabled={!url || zoom <= 70} aria-label={t('workspace.browserZoomOut')} onClick={() => command('zoomOut')}><Minus /></Button>
                <Button variant="ghost" size="sm" className="w-12 px-1 text-[13px] tabular-nums" disabled={!url}
                  aria-label={t('workspace.browserZoomReset')} onClick={() => command('zoomReset')}>{zoom}%</Button>
                <Button variant="ghost" size="icon-sm" disabled={!url || zoom >= 150} aria-label={t('workspace.browserZoomIn')} onClick={() => command('zoomIn')}><Plus /></Button>
              </div>
              <div className="my-1 border-t border-border/60" />
              <Button variant="ghost" className={menuItem} disabled={!url} onClick={copy}><LinkSimple />{t('workspace.browserCopy')}</Button>
              <Button variant="ghost" className={menuItem} disabled={!url} onClick={() => command('mute')}>
                {page?.muted ? <SpeakerHigh /> : <SpeakerSlash />}
                {t(page?.muted ? 'workspace.browserUnmute' : 'workspace.browserMute')}
              </Button>
              <Button variant="ghost" className={menuItem} disabled={!url} onClick={external}><ArrowSquareOut />{t('workspace.browserExternal')}</Button>
            </PopoverContent>
          </Popover>
        </>}
        {page?.loading && <div role="status" aria-label={t('common.loading')} className="absolute inset-x-0 bottom-0 h-0.5 animate-pulse bg-primary motion-reduce:animate-none" />}
        {notice && <span role="status" className="pointer-events-none absolute right-2 max-w-[95%] rounded-md bg-foreground px-3 py-1.5 text-xs text-background shadow">{t(notice)}</span>}
      </div>
      <div ref={surface} data-browser-viewport className="relative ml-[3px] flex min-h-0 flex-1 items-center justify-center overflow-hidden">
        {(!api || !url || error) && (
          <div role={error ? 'alert' : 'region'} aria-label={title} aria-describedby={descriptionId} className="max-w-sm p-6 text-center">
            {error ? <WarningCircle size={42} className="mx-auto text-muted-foreground/70" />
              : <Globe weight="duotone" size={42} className="mx-auto text-muted-foreground/70" />}
            <h2 className="mt-3.5 text-base font-medium">{title}</h2>
            <p id={descriptionId} className="mt-1.5 text-sm leading-6 text-muted-foreground">
              {t(error ? failures[error] : api ? 'workspace.browserEmptyDescription' : 'workspace.browserWebHint')}
            </p>
            {error && error !== 'blocked' && <Button variant="outline" size="sm" className="mt-4" onClick={() => command('reload')}>
              <ArrowClockwise />{t('workspace.browserRetry')}
            </Button>}
          </div>
        )}
        {/* Only populated transiently while a native page is covered by app UI. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img ref={placeholder} alt="" hidden className="pointer-events-none absolute inset-0 size-full" />
      </div>
    </section>
  );
}
