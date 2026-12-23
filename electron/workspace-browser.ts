import { randomUUID } from 'node:crypto';
import { BrowserWindow, shell, WebContentsView } from 'electron';
import type { BrowserBounds, BrowserCommand, BrowserEvent, BrowserPage, BrowserTarget } from '../src/lib/workspace/browser-api';
import { normalizeBrowserUrl } from '../src/lib/workspace/browser-url';
import { createBrowserSession, isBrowserNavigationAllowed } from './browser-policy';

const SHORTCUTS = new Map<string, 'address' | 'close' | 'toggle' | 'reload' | 'back' | 'forward' | 'zoomIn' | 'zoomOut' | 'zoomReset'>([
  ['l', 'address'], ['w', 'close'], ['t', 'toggle'], ['r', 'reload'], ['f5', 'reload'],
  ['[', 'back'], [']', 'forward'], ['+', 'zoomIn'], ['=', 'zoomIn'], ['-', 'zoomOut'], ['0', 'zoomReset'],
]);
interface Tab {
  target: BrowserTarget;
  project: string;
  page: BrowserPage;
  view?: WebContentsView;
  bounds?: Electron.Rectangle;
}

function key(target: BrowserTarget) {
  return JSON.stringify([target.sessionId, target.tabId]);
}

function validTarget(target: BrowserTarget) {
  return typeof target?.sessionId === 'string' && target.sessionId.length <= 512
    && typeof target.tabId === 'string' && target.tabId.length > 0 && target.tabId.length <= 512;
}

function newPage(): BrowserPage {
  return {
    url: '', title: '', loading: false, canGoBack: false, canGoForward: false,
    muted: true, zoom: 100, error: null,
  };
}

export class WorkspaceBrowser {
  private readonly tabs = new Map<string, Tab>();
  private readonly sessions = new Map<string, Electron.Session>();
  private active?: Tab;

  constructor(
    private readonly win: BrowserWindow,
    private readonly port: () => number | null,
    private readonly socketPort: () => number | null,
  ) {
    const host = win.webContents;
    // Only the app's top-level frame gets a bridge. A guest, iframe or another
    // Electron window cannot issue commands for this window, even with a tab ID.
    const trusted = (event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) =>
      event.sender === host && event.senderFrame === host.mainFrame
      && !!this.port() && event.senderFrame.url.startsWith('http://127.0.0.1:' + this.port() + '/');
    host.ipc.on('workspace-browser:command', (event, target: BrowserTarget, command: BrowserCommand) => {
      if (trusted(event) && validTarget(target) && command) this.command(target, command);
    });
    host.ipc.on('workspace-browser:clear', (event, sessionId: string) => {
      if (!trusted(event)) return;
      for (const tab of this.tabs.values()) {
        if (tab.target.sessionId === sessionId) this.close(tab);
      }
    });
    host.ipc.handle('workspace-browser:capture', (event, target: BrowserTarget) =>
      trusted(event) && validTarget(target) ? this.capture(target) : null);

    host.on('did-start-navigation', details => {
      if (details.isMainFrame && !details.isSameDocument) this.reset();
    });
    host.on('render-process-gone', () => this.reset());
    win.on('closed', () => this.reset());
    win.on('hide', () => this.updateVisibility(false));
    win.on('minimize', () => this.updateVisibility(false));
    win.on('restore', () => this.updateVisibility());
    win.on('show', () => this.updateVisibility());
  }

  reset() {
    for (const tab of this.tabs.values()) this.close(tab);
  }

  ownsSession(session: Electron.Session) {
    return Array.from(this.sessions.values()).includes(session);
  }

  private readonly protectedPorts = () =>
    [this.port(), this.socketPort()].filter((port): port is number => port !== null);

  private allowed(url: string) {
    return !!this.port() && isBrowserNavigationAllowed(url, this.protectedPorts());
  }

  private send(event: BrowserEvent) {
    if (!this.win.isDestroyed() && !this.win.webContents.isDestroyed()) {
      this.win.webContents.send('workspace-browser:event', event);
    }
  }

  private publish(tab: Tab) {
    const wc = tab.view?.webContents;
    if (wc && !wc.isDestroyed()) {
      tab.page.canGoBack = wc.navigationHistory.canGoBack();
      tab.page.canGoForward = wc.navigationHistory.canGoForward();
    }
    this.send({ ...tab.target, type: 'state', page: tab.page });
  }

  private release(tab: Tab) {
    const view = tab.view;
    if (!view) return;
    tab.view = undefined;
    if (!this.win.isDestroyed()) this.win.contentView.removeChildView(view);
    if (!view.webContents.isDestroyed()) view.webContents.close({ waitForBeforeUnload: false });
  }

  private close(tab: Tab) {
    if (this.active === tab) this.active = undefined;
    this.tabs.delete(key(tab.target));
    this.release(tab);
    const partition = this.sessions.get(tab.project);
    if (partition && !Array.from(this.tabs.values()).some(other => other.project === tab.project)) {
      this.sessions.delete(tab.project);
      void partition.closeAllConnections().catch(() => {});
      void partition.clearData().catch(() => {});
    }
  }

  private updateVisibility(visible = !this.win.isDestroyed() && this.win.isVisible() && !this.win.isMinimized()) {
    const tab = this.active;
    if (!tab?.view) return;
    const { view, page } = tab;
    const wc = view.webContents;
    const show = visible && !!tab.bounds && !page.error;
    wc.setAudioMuted(!show || page.muted);
    if (view.getVisible() === show) return;
    if (!show && wc.isFocused() && !this.win.isDestroyed()) this.win.webContents.focus();
    view.setVisible(show);
    if (show && wc.getZoomFactor() !== page.zoom / 100) wc.setZoomFactor(page.zoom / 100);
  }

  private position(tab: Tab, rect: BrowserBounds) {
    if (!rect || ![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)) return;
    const scale = this.win.webContents.getZoomFactor();
    const [width, height] = this.win.getContentSize();
    const x = Math.max(0, Math.round(rect.x * scale));
    const y = Math.max(0, Math.round(rect.y * scale));
    const w = Math.min(width, Math.round((rect.x + rect.width) * scale)) - x;
    const h = Math.min(height, Math.round((rect.y + rect.height) * scale)) - y;
    if (rect.y < 48 || w <= 0 || h <= 0) {
      if (this.active === tab) this.updateVisibility(false);
      tab.bounds = undefined;
      return;
    }
    const previous = tab.bounds;
    const changed = this.active !== tab;
    if (changed) {
      this.updateVisibility(false);
      this.active = tab;
    }
    if (!previous || previous.x !== x || previous.y !== y || previous.width !== w || previous.height !== h) {
      tab.bounds = { x, y, width: w, height: h };
      tab.view?.setBounds(tab.bounds);
    }
    if (!previous || changed) this.updateVisibility();
  }

  private async capture(target: BrowserTarget) {
    const tab = this.tabs.get(key(target));
    const view = tab?.view;
    if (!tab || !view?.getVisible() || tab !== this.active) return null;
    try {
      const image = await view.webContents.capturePage();
      if (tab !== this.active || tab.view !== view || image.isEmpty()) return null;
      const width = Math.min(1280, view.getBounds().width);
      return 'data:image/jpeg;base64,' + image.resize({ width, quality: 'good' }).toJPEG(87).toString('base64');
    } catch {
      return null; // The tab can close while the compositor is taking the snapshot.
    }
  }

  private command({ sessionId, tabId }: BrowserTarget, command: BrowserCommand) {
    const target = { sessionId, tabId };
    const id = key(target);
    let tab = this.tabs.get(id);
    if (command.type === 'mount') {
      if (typeof command.directory !== 'string' || command.directory.length > 32768) return;
      const project = command.directory ? 'project:' + command.directory : 'chat:' + sessionId;
      // A directory can change without changing the chat ID. Never move the
      // old document, its cookies or a one-shot chat URL to another project.
      const changedProject = tab && tab.project !== project;
      if (tab && changedProject) {
        this.close(tab);
        tab = undefined;
      }
      if (!tab) {
        tab = { target, project, page: newPage() };
        this.tabs.set(id, tab);
        if (!changedProject && command.initialUrl) return this.navigate(tab, command.initialUrl);
      }
      this.publish(tab);
      return;
    }
    if (!tab) return;
    const wc = tab.view?.webContents;
    const page = tab.page;
    switch (command.type) {
      case 'bounds': return this.position(tab, command.bounds);
      case 'hide':
        if (this.active === tab) {
          this.updateVisibility(false);
          this.active = undefined;
        }
        return;
      case 'close': return this.close(tab);
      case 'navigate': return this.navigate(tab, command.url);
      case 'reload':
        if (page.error && page.url) return this.navigate(tab, page.url);
        wc?.reload();
        return;
      case 'back': wc?.navigationHistory.goBack(); return;
      case 'forward': wc?.navigationHistory.goForward(); return;
      case 'stop': wc?.stop(); return;
      case 'external':
        if (this.allowed(page.url)) {
          void shell.openExternal(page.url).catch(() => this.send({ ...target, type: 'blocked' }));
        }
        return;
      case 'mute':
        page.muted = !page.muted;
        if (this.active === tab) this.updateVisibility();
        break;
      case 'zoomIn':
      case 'zoomOut':
      case 'zoomReset':
        page.zoom = command.type === 'zoomReset' ? 100
          : Math.max(70, Math.min(150, page.zoom + (command.type === 'zoomIn' ? 10 : -10)));
        wc?.setZoomFactor(page.zoom / 100);
        break;
      default: return;
    }
    this.publish(tab);
  }

  private navigate(tab: Tab, input: string) {
    const url = normalizeBrowserUrl(input);
    if (!url || !this.allowed(url)) {
      if (tab.page.url) return this.send({ ...tab.target, type: 'blocked' });
      tab.page.error = 'blocked';
      return this.publish(tab);
    }
    // Until commit, the address must still describe the visible document.
    const current = tab.view?.webContents.getURL();
    if (!current || tab.page.error || !this.allowed(current)) {
      tab.page.url = url;
      tab.page.title = '';
    }
    tab.page.error = null;
    tab.page.loading = true;
    if (!tab.view) this.createView(tab);
    const wc = tab.view!.webContents;
    if (this.active === tab) this.updateVisibility();
    this.publish(tab);
    // did-fail-load reports failures, including ordinary in-page navigations.
    void wc.loadURL(url).catch(() => {});
  }

  private createView(tab: Tab) {
    let partition = this.sessions.get(tab.project);
    if (!partition) {
      partition = createBrowserSession(randomUUID(), this.protectedPorts);
      this.sessions.set(tab.project, partition);
    }
    const view = new WebContentsView({
      webPreferences: {
        session: partition, sandbox: true, contextIsolation: true, nodeIntegration: false,
        webSecurity: true, allowRunningInsecureContent: false, webviewTag: false,
        disableDialogs: true, devTools: false, backgroundThrottling: true,
        autoplayPolicy: 'user-gesture-required',
      },
    });
    tab.view = view;
    view.setVisible(false);
    if (tab.bounds) view.setBounds(tab.bounds);
    this.win.contentView.addChildView(view);
    const wc = view.webContents;
    wc.setAudioMuted(true);
    const { page, target } = tab;

    // Route each request once through the workspace's normal tab lifecycle.
    // Chromium must never create an unmanaged native window for the guest.
    wc.setWindowOpenHandler(({ url }) => {
      if (this.active === tab && tab.view === view && view.getVisible()) {
        if (this.allowed(url)) this.send({ ...target, type: 'openTab', url });
        else this.send({ ...target, type: 'blocked' });
      }
      return { action: 'deny' };
    });
    const guard = (event: Electron.Event & { url: string }) => {
      if (this.allowed(event.url)) return;
      event.preventDefault();
      if (tab.view === view) this.send({ ...target, type: 'blocked' });
    };
    wc.on('will-navigate', guard);
    wc.on('will-redirect', event => { if (event.isMainFrame) guard(event); });
    wc.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown' || tab.view !== view || !view.getVisible()) return;
      const key = input.key.toLowerCase();
      if (!(process.platform === 'darwin' ? input.meta : input.control) && key !== 'f5') return;
      const action = SHORTCUTS.get(key);
      if (!action) return;
      event.preventDefault();
      if (action === 'address' || action === 'close' || action === 'toggle') {
        this.win.webContents.focus();
        this.send({ ...target, type: action });
      } else this.command(target, { type: action });
    });

    wc.on('did-start-loading', () => {
      if (tab.view !== view) return;
      page.loading = true;
      this.publish(tab);
    });
    const sync = () => {
      if (tab.view !== view) return;
      const url = wc.getURL();
      if (this.allowed(url) && !page.error && !wc.isLoadingMainFrame()) {
        page.url = url;
        page.title = wc.getTitle().replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim().slice(0, 160);
      }
      this.publish(tab);
    };
    wc.on('page-title-updated', sync);
    wc.on('did-navigate-in-page', (_event, _url, main) => { if (main) sync(); });
    wc.on('did-navigate', (_event, url) => {
      if (tab.view !== view || !this.allowed(url)) return;
      Object.assign(page, { url, error: null, title: '' });
      wc.setZoomFactor(page.zoom / 100);
      if (this.active === tab) this.updateVisibility();
      this.publish(tab);
    });
    wc.on('did-stop-loading', () => {
      if (tab.view !== view) return;
      page.loading = false;
      // Cancelling the first load (including a blocked redirect or download)
      // may yield ERR_ABORTED without committing any document.
      if (!page.error && !this.allowed(wc.getURL())) {
        page.error = 'load';
        if (this.active === tab) this.updateVisibility(false);
      }
      sync();
    });
    wc.on('did-fail-load', (_event, code, _reason, url, main) => {
      if (tab.view !== view || !main || code === -3) return;
      if (this.allowed(url)) page.url = url;
      page.title = '';
      page.error = 'load';
      page.loading = false;
      if (this.active === tab) this.updateVisibility(false);
      this.publish(tab);
    });
    const lost = () => {
      if (tab.view !== view) return;
      this.release(tab);
      Object.assign(page, { error: 'crash', loading: false, canGoBack: false, canGoForward: false });
      this.publish(tab);
    };
    wc.on('render-process-gone', lost);
    wc.on('destroyed', lost);
  }
}
