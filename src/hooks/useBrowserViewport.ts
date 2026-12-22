'use client';

import { useLayoutEffect, useRef } from 'react';
import type { BrowserBounds, BrowserTarget, WorkspaceBrowserAPI } from '@/lib/workspace/browser-api';

// Electron child views are always above the renderer. Radix portals are mounted
// under body, outside the tree that owns the browser surface.
const portals = [
  '[data-sidebar-overlay]',
  '[data-radix-popper-content-wrapper]',
  '[data-slot="dialog-overlay"]',
  '[data-slot="sheet-overlay"]',
  '[data-slot="alert-dialog-overlay"]',
  '[data-slot="select-content"]',
  '[aria-modal="true"]',
].join(',');

function isCovered(surface: DOMRect) {
  if (document.body.style.pointerEvents === 'none') return true;
  // A transcript may contain thousands of nodes. Check only body-level portals.
  for (const node of document.body.children) {
    if (!node.matches(portals)) continue;
    const rect = node.getBoundingClientRect();
    if (rect.width && rect.height && rect.right > surface.left && rect.left < surface.right
      && rect.bottom > surface.top && rect.top < surface.bottom) return true;
  }
  return false;
}

export function useBrowserViewport(
  api: WorkspaceBrowserAPI | undefined,
  target: BrowserTarget,
  active: boolean,
) {
  const surface = useRef<HTMLDivElement>(null);
  const placeholder = useRef<HTMLImageElement>(null);

  useLayoutEffect(() => {
    const element = surface.current;
    const image = placeholder.current;
    if (!active || !element || !image || !api) return;
    let last: BrowserBounds | undefined;
    let frame = 0;
    let generation = 0;
    let covered = false;
    let timeout: ReturnType<typeof setTimeout> | undefined;

    const hide = () => {
      if (last) api.send(target, { type: 'hide' });
      last = undefined;
    };

    // Hold a single in-memory frame during a menu/dialog. Never let a delayed
    // capture hide a newer tab or a quickly reopened page.
    const cover = async () => {
      const request = ++generation;
      timeout = setTimeout(() => {
        if (generation === request) hide();
      }, 180);
      try {
        const src = await api.capture(target);
        if (generation !== request || !src) return;
        image.src = src;
        await image.decode();
        if (generation === request) image.hidden = false;
      } catch {
        // If capture is unavailable the overlay still needs a clear surface.
      } finally {
        if (generation === request) {
          clearTimeout(timeout);
          hide();
        }
      }
    };

    const measure = () => {
      frame = 0;
      const rect = element.getBoundingClientRect();
      const obscured = isCovered(rect);
      if (covered !== obscured) {
        covered = obscured;
        if (covered && last) void cover();
        if (!covered) {
          generation++;
          clearTimeout(timeout);
          image.hidden = true;
          image.removeAttribute('src');
        }
      }
      if (covered) return;
      if (!rect.width || !rect.height || document.hidden) {
        hide();
        return;
      }
      const { x, y, width, height } = rect;
      if (last && last.x === x && last.y === y && last.width === width && last.height === height) return;
      last = { x, y, width, height };
      api.send(target, { type: 'bounds', bounds: last });
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    // ResizeObserver runs after layout, before paint. Waiting another frame here
    // makes the native surface visibly lag the split handle while dragging.
    const resize = new ResizeObserver(() => {
      if (!frame) measure();
    });
    resize.observe(element);
    // The collapsed sidebar stays mounted and animates over a fullscreen page.
    let sidebar: Element | undefined;
    const observeSidebar = () => {
      const overlay = Array.from(document.body.children).find(node => node.hasAttribute('data-sidebar-overlay'));
      if (sidebar === overlay) return;
      if (sidebar) resize.unobserve(sidebar);
      sidebar = overlay;
      if (sidebar) resize.observe(sidebar);
    };
    observeSidebar();
    const mutations = new MutationObserver(() => {
      observeSidebar();
      schedule();
    });
    mutations.observe(document.body, { childList: true, attributes: true, attributeFilter: ['style'] });
    window.addEventListener('resize', schedule);
    document.addEventListener('visibilitychange', schedule);
    measure();
    return () => {
      generation++;
      clearTimeout(timeout);
      cancelAnimationFrame(frame);
      resize.disconnect();
      mutations.disconnect();
      window.removeEventListener('resize', schedule);
      document.removeEventListener('visibilitychange', schedule);
      image.hidden = true;
      image.removeAttribute('src');
      api.send(target, { type: 'hide' });
    };
  }, [api, target, active]);

  return { surface, placeholder };
}
