import { Parser } from 'htmlparser2';
import { createPreviewAssetResolver } from './preview-asset-resolver';
import { fetchRelativePreviewAsset } from './preview-relative-assets';

const SAFE_TAGS = new Set(['div', 'span', 'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'b', 'em', 'i', 'u', 's', 'del', 'ins', 'small', 'mark', 'sub', 'sup', 'code', 'pre', 'blockquote', 'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'br', 'hr', 'section', 'article', 'header', 'footer', 'main', 'nav', 'aside', 'figure', 'figcaption', 'details', 'summary', 'a', 'img']);
const VOID_TAGS = new Set(['img', 'br', 'hr']);
const BLOCKED_TAGS = new Set(['script', 'iframe', 'object', 'embed', 'svg', 'math', 'form', 'input', 'button', 'textarea', 'select', 'option', 'video', 'audio', 'source', 'picture', 'canvas', 'link', 'meta', 'base']);
const SAFE_ATTRIBUTES = new Set(['id', 'class', 'title', 'alt', 'width', 'height', 'colspan', 'rowspan', 'role', 'aria-label']);
const CSS_PROPERTIES = new Set(['color', 'background-color', 'display', 'width', 'height', 'min-width', 'max-width', 'min-height', 'max-height', 'margin', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left', 'padding', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left', 'font-family', 'font-size', 'font-style', 'font-weight', 'line-height', 'letter-spacing', 'text-align', 'text-decoration', 'white-space', 'word-break', 'overflow', 'overflow-x', 'overflow-y', 'border', 'border-width', 'border-style', 'border-color', 'border-radius', 'box-sizing', 'vertical-align', 'opacity', 'gap', 'row-gap', 'column-gap', 'flex', 'flex-direction', 'flex-wrap', 'align-items', 'justify-content', 'grid-template-columns', 'grid-template-rows']);
const MAX_NODES = 10000;
const MAX_DEPTH = 100;
const MAX_OUTPUT = 20 * 1024 * 1024;

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!);
}

function safeDeclarations(css: string): string {
  if (css.length > 32768 || /[\\@<>]|\/\*|\*\//.test(css)) return '';
  return css.split(';').flatMap(declaration => {
    const separator = declaration.indexOf(':');
    if (separator < 1) return [];
    const property = declaration.slice(0, separator).trim().toLowerCase();
    const value = declaration.slice(separator + 1).trim();
    const layoutProperties = new Set(['background', 'position', 'top', 'right', 'bottom', 'left', 'box-shadow', 'border-collapse', 'table-layout', 'overflow-wrap', 'scrollbar-width', 'scroll-behavior', 'scroll-padding-top', 'scroll-margin-top', 'cursor', 'font', 'color-scheme']);
    if ((!CSS_PROPERTIES.has(property) && !layoutProperties.has(property) && !/^--[a-z0-9_-]+$/.test(property)) || !value || !/^[\w\s#.,%()+/!:'"-]+$/.test(value) || /url\s*\(|(?:image|expression)\s*\(|https?:|javascript:/i.test(value)) return [];
    return [`${property}:${value}`];
  }).join(';');
}

function safeStylesheet(css: string, depth = 0): string {
  if (css.length > 65536) return '';
  // Comments are common in otherwise safe stylesheets; remove only complete
  // comments before applying the existing conservative CSS checks.
  css = css.replace(/\/\*[\s\S]*?\*\//g, '');
  if (depth > 3 || /[\\<>]|\/\*|\*\//.test(css)) return '';
  const rules: string[] = [];
  let position = 0;
  while (position < css.length) {
    const open = css.indexOf('{', position);
    if (open < 0) return css.slice(position).trim() ? '' : rules.join('\n');
    let close = open + 1, nesting = 1;
    for (; close < css.length && nesting; close++) {
      if (css[close] === '{') nesting++;
      else if (css[close] === '}') nesting--;
    }
    if (nesting) return '';
    close--;
    const selector = css.slice(position, open).trim();
    if (/^@media\s*(?:\([^{};@]+\)|(?:screen|print)(?:\s+and\s+\([^{};@]+\))?)$/i.test(selector)) {
      const nested = safeStylesheet(css.slice(open + 1, close), depth + 1);
      if (nested) rules.push(`${selector}{${nested}}`);
      position = close + 1;
      continue;
    }
    if (selector.startsWith('@')) { position = close + 1; continue; }
    if (css.slice(open + 1, close).includes('{')) return '';
    if (!selector || !/^[\w\s#.,:>+~*\-\[\]="'()^$|]+$/.test(selector)) return '';
    const declarations = safeDeclarations(css.slice(open + 1, close));
    if (declarations) rules.push(`${selector}{${declarations}}`);
    position = close + 1;
  }
  return rules.join('\n');
}

type Part = { kind: 'text'; value: string } | { kind: 'image'; src: string; alt: string; attributes: string };

/** Rebuild HTML from an allowlist, with no scripts, navigation or external resources. */
export async function preparePreviewHtml(options: {
  text: string;
  sessionId: string;
  filePath: string;
  signal?: AbortSignal;
  fetchAsset?: typeof fetchRelativePreviewAsset;
}): Promise<{ html: string; dispose: () => void }> {
  const assets = createPreviewAssetResolver(options);
  const parts: Part[] = [];
  const stack: Array<{ name: string; kind: 'emit' | 'skip' | 'transparent' | 'style' | 'image'; css?: string }> = [];
  let nodes = 0, blocked = 0, outputSize = 0;
  const append = (value: string) => {
    outputSize += value.length;
    if (outputSize > MAX_OUTPUT) throw new Error('HTML preview exceeds complexity limit');
    parts.push({ kind: 'text', value });
  };
  try {
    const parser = new Parser({
      onopentag(name, attributes) {
        if (++nodes > MAX_NODES || stack.length >= MAX_DEPTH) throw new Error('HTML preview exceeds complexity limit');
        if (blocked || BLOCKED_TAGS.has(name)) { blocked++; stack.push({ name, kind: 'skip' }); return; }
        if (name === 'style') { stack.push({ name, kind: 'style', css: '' }); return; }
        if (!SAFE_TAGS.has(name)) { stack.push({ name, kind: 'transparent' }); return; }
        const safeAttrs: string[] = [];
        for (const [attribute, value] of Object.entries(attributes)) {
          if (value.length > 4096) continue;
          if (SAFE_ATTRIBUTES.has(attribute)) safeAttrs.push(`${attribute}="${escapeHtml(value)}"`);
          else if (attribute === 'style') {
            const style = safeDeclarations(value);
            if (style) safeAttrs.push(`style="${escapeHtml(style)}"`);
          } else if (name === 'a' && attribute === 'href' && /^#[\w:.-]+$/.test(value)) {
            // Relative fragments in srcdoc otherwise resolve against the host app.
            safeAttrs.push(`href="about:srcdoc${escapeHtml(value)}"`);
          }
        }
        const suffix = safeAttrs.length ? ` ${safeAttrs.join(' ')}` : '';
        if (name === 'img') {
          outputSize += suffix.length + (attributes.alt || '').length;
          if (outputSize > MAX_OUTPUT) throw new Error('HTML preview exceeds complexity limit');
          parts.push({ kind: 'image', src: attributes.src || '', alt: attributes.alt || '', attributes: suffix });
          stack.push({ name, kind: 'image' });
        } else {
          append(`<${name}${suffix}>`);
          stack.push({ name, kind: 'emit' });
        }
      },
      ontext(text) {
        if (blocked) return;
        const active = stack.at(-1);
        if (active?.kind === 'style') { active.css = (active.css || '') + text; return; }
        append(escapeHtml(text));
      },
      onclosetag() {
        const entry = stack.pop();
        if (!entry) return;
        if (entry.kind === 'skip') { blocked--; return; }
        if (entry.kind === 'style') {
          const css = safeStylesheet(entry.css || '');
          if (css) append(`<style>${css}</style>`);
        } else if (entry.kind === 'emit' && !VOID_TAGS.has(entry.name)) append(`</${entry.name}>`);
      },
    }, { decodeEntities: true });
    parser.end(options.text);
    let content = '';
    for (const part of parts) {
      if (options.signal?.aborted) throw new Error('Preview cancelled');
      if (part.kind === 'text') content += part.value;
      else {
        const url = part.src ? await assets.resolve(part.src) : undefined;
        content += url ? `<img src="${escapeHtml(url)}"${part.attributes}>` : `<span>${escapeHtml(part.alt)}</span>`;
      }
      if (content.length > MAX_OUTPUT) throw new Error('HTML preview exceeds complexity limit');
    }
    const policy = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src 'none'; media-src 'none'; form-action 'none'; base-uri 'none'";
    return { html: `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"></head><body>${content}</body></html>`, dispose: () => assets.dispose() };
  } catch (error) {
    assets.dispose();
    throw error;
  }
}
