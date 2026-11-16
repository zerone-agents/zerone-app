import {
  imagePlugin, pdfPlugin, officePlugin, textPlugin, videoPlugin, audioPlugin,
  epubPlugin, xpsPlugin, ofdPlugin, archivePlugin, emailPlugin, drawingPlugin,
  xmindPlugin, cadPlugin, model3dPlugin, gisPlugin, assetPlugin, fallbackPlugin,
  type PreviewPlugin, type OfficePluginOptions,
} from '@open-file-viewer/core';
import { getPreviewPluginOrder, requiresOfflineFallback, type PreviewPluginName } from './preview-format-policy';
import { getLocalPdfOptions } from './preview-pdf-assets';
import { preparePreviewMarkdown } from './preview-markdown';
import { preparePreviewHtml } from './preview-html';

/** Assemble plugins consistently for both preview surfaces. */
export function getOfflineOfficeOptions(pdfAssetBase: string): OfficePluginOptions {
  return { pdf: getLocalPdfOptions(pdfAssetBase), docx: { renderAltChunks: false } };
}

export function createPreviewPlugins(fileName: string, pdfAssetBase: string, markdownScope?: { sessionId: string; filePath: string }, onFallback?: () => void): PreviewPlugin[] {
  const text = textPlugin();
  const pdfOptions = getLocalPdfOptions(pdfAssetBase);
  const textWithMdx: PreviewPlugin = {
    ...text,
    match: (file) => file.extension.toLowerCase() === 'mdx' || text.match(file),
    render: async (ctx) => {
      const extension = ctx.file.extension.toLowerCase();
      if (extension !== 'md' && extension !== 'mdx') return text.render(ctx);
      if (!markdownScope || !(ctx.file.source instanceof Blob)) throw new Error('Markdown preview requires an authorized source');
      const prepared = await preparePreviewMarkdown({
        text: await ctx.file.source.text(), ...markdownScope, signal: ctx.signal,
      });
      try {
        const instance = await text.render({
          ...ctx,
          file: { ...ctx.file, extension: 'md', mimeType: 'text/markdown', source: new Blob([prepared.html], { type: 'text/markdown' }) },
        });
        if (ctx.signal?.aborted) { instance.destroy(); throw new Error('Preview cancelled'); }
        return { ...instance, destroy: () => { try { instance.destroy(); } finally { prepared.dispose(); } } };
      } catch (error) {
        prepared.dispose();
        throw error;
      }
    },
  };
  const factories: Record<PreviewPluginName, () => PreviewPlugin> = {
    image: imagePlugin,
    pdf: () => pdfPlugin(pdfOptions),
    office: () => officePlugin(getOfflineOfficeOptions(pdfAssetBase)),
    html: () => ({
      name: 'html',
      match: file => ['html', 'htm'].includes(file.extension.toLowerCase()),
      render: async ctx => {
        if (!markdownScope || !(ctx.file.source instanceof Blob)) throw new Error('HTML preview requires an authorized source');
        const prepared = await preparePreviewHtml({ text: await ctx.file.source.text(), ...markdownScope, signal: ctx.signal });
        if (ctx.signal?.aborted) { prepared.dispose(); throw new Error('Preview cancelled'); }
        try {
          const frame = document.createElement('iframe');
          frame.title = ctx.file.name;
          frame.setAttribute('sandbox', '');
          frame.referrerPolicy = 'no-referrer';
          frame.style.cssText = 'width:100%;height:100%;border:0';
          frame.srcdoc = prepared.html;
          ctx.viewport.appendChild(frame);
          return { destroy: () => { frame.remove(); prepared.dispose(); } };
        } catch (error) {
          prepared.dispose();
          throw error;
        }
      },
    }),
    text: () => textWithMdx,
    video: videoPlugin,
    audio: audioPlugin,
    epub: epubPlugin,
    xps: xpsPlugin,
    ofd: ofdPlugin,
    archive: archivePlugin,
    email: emailPlugin,
    drawing: drawingPlugin,
    xmind: xmindPlugin,
    cad: cadPlugin,
    model3d: model3dPlugin,
    gis: gisPlugin,
    asset: assetPlugin,
    fallback: () => {
      const plugin = fallbackPlugin();
      return onFallback ? { ...plugin, render: async () => { onFallback(); return { destroy() {} }; } } : plugin;
    },
  };
  return getPreviewPluginOrder(fileName).map((name) => {
    const plugin = factories[name]();
    if (name === 'fallback') return plugin;
    return {
      ...plugin,
      match: (file) => {
        // PSD resource bounds remain unverified after the upstream parser upgrade;
        // PostScript's embedded PDF ignores local resource options. Use fallback.
        const unsafeExtension = ['psd', 'psb', 'ai', 'eps', 'ps'].includes(file.extension.toLowerCase());
        const unsafeMime = ['image/vnd.adobe.photoshop', 'application/postscript'].includes(file.mimeType.toLowerCase());
        return !unsafeExtension && !unsafeMime && !requiresOfflineFallback(file.extension, file.mimeType) && plugin.match(file);
      },
    };
  });
}
