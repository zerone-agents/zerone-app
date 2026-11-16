import type { PdfPluginOptions } from '@open-file-viewer/core';

export function getLocalPdfOptions(base: string): PdfPluginOptions {
  if (!base.startsWith('/') || base.startsWith('//') || base.includes('\\') || !base.endsWith('/')) {
    throw new Error('PDF asset directory must be a same-origin path');
  }
  return {
    workerSrc: `${base}pdf.worker.min.mjs`,
    legacyWorkerSrc: `${base}pdf.worker.legacy.min.mjs`,
    cMapUrl: `${base}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${base}standard_fonts/`,
    wasmUrl: `${base}wasm/`,
    webFallbackScripts: 'never',
  };
}
