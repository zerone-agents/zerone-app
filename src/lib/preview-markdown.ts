import { Marked, type Tokens } from 'marked';
import katex from 'katex';
import { fetchRelativePreviewAsset, resolveRelativePreviewAsset } from './preview-relative-assets';
import { createPreviewAssetResolver } from './preview-asset-resolver';
import { extractFrontmatter } from './frontmatter';
const SAFE_HTML_TAGS = new Set(['b', 'strong', 'i', 'em', 'u', 's', 'del', 'ins', 'sub', 'sup', 'kbd', 'code', 'pre', 'br', 'p', 'div', 'span', 'ul', 'ol', 'li', 'blockquote', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'hr']);
const RAW_HTML_TAGS = new Set(['script', 'style', 'svg', 'math', 'iframe', 'object', 'embed', 'template']);

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!);
}

/** Build inert HTML for the viewer, resolving local images through session authorization. */
export async function preparePreviewMarkdown(options: {
  text: string;
  sessionId: string;
  filePath: string;
  signal?: AbortSignal;
  fetchAsset?: typeof fetchRelativePreviewAsset;
}): Promise<{ html: string; dispose: () => void }> {
  const assets = createPreviewAssetResolver(options);
  const resources: Array<Tokens.Image | Tokens.HTML | Tokens.Tag> = [];
  const safeHtml = new WeakMap<object, string>();
  const dispose = () => assets.dispose();
  const parser = new Marked({
    renderer: {
      html(token) { return safeHtml.get(token) ?? escapeHtml(token.text); },
      image({ href, text, title }) {
        const alt = escapeHtml(text);
        if (!assets.has(href)) return `<span>${alt}</span>`;
        return `<img src="${escapeHtml(href)}" alt="${alt}"${title ? ` title="${escapeHtml(title)}"` : ''}>`;
      },
      link({ href, tokens }) {
        const content = this.parser.parseInline(tokens);
        if (href.startsWith('#')) return `<a href="${escapeHtml(href)}">${content}</a>`;
        if (/^https?:\/\//i.test(href)) return `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${content}</a>`;
        if (resolveRelativePreviewAsset(options.filePath, href)) return `<a href="#" data-preview-relative="${escapeHtml(href)}">${content}</a>`;
        return `<span>${content}</span>`;
      },
    },
  });
  let renderedMath = 0;
  const renderMath = (source: string, displayMode: boolean) => {
    const delimiter = displayMode ? '$$' : '$';
    if (++renderedMath > 500 || source.length > 4096) return escapeHtml(`${delimiter}${source}${delimiter}`);
    return katex.renderToString(source, {
      displayMode, output: 'html', throwOnError: false, trust: false, maxExpand: 1000, maxSize: 50,
    });
  };
  parser.use({ extensions: [
    {
      name: 'displayMath', level: 'block',
      start: src => src.indexOf('$$'),
      tokenizer(src) {
        const match = /^\$\$[ \t]*\n?([\s\S]+?)\n?\$\$(?:[ \t]*\n|$)/.exec(src);
        return match ? { type: 'displayMath', raw: match[0], text: match[1] } : undefined;
      },
      renderer: token => `${renderMath(String(token.text), true)}\n`,
    },
    {
      name: 'inlineMath', level: 'inline',
      start: src => src.indexOf('$'),
      tokenizer(src) {
        const match = /^\$(?![$\s])((?:\\.|[^$\\\n])+?)(?<!\s)\$(?!\$)/.exec(src);
        return match ? { type: 'inlineMath', raw: match[0], text: match[1] } : undefined;
      },
      renderer: token => renderMath(String(token.text), false),
    },
  ] });
  try {
    const frontmatter = extractFrontmatter(options.text);
    const tokens = parser.lexer(frontmatter?.body ?? options.text);
    parser.walkTokens(tokens, token => {
      if (token.type === 'image' || token.type === 'html') resources.push(token as Tokens.Image | Tokens.HTML | Tokens.Tag);
    });
    for (const resource of resources) {
      if (resource.type === 'image') {
        resource.href = await assets.resolve(resource.href) ?? '';
        continue;
      }
      if ('inRawBlock' in resource && resource.inRawBlock) {
        safeHtml.set(resource, escapeHtml(resource.text));
        continue;
      }
      const pattern = /<\/?[a-z][\w:-]*(?:[^<>"']|"[^"]*"|'[^']*')*>/gi;
      let output = '', position = 0, blockedTag = '';
      for (const match of resource.text.matchAll(pattern)) {
        const index = match.index;
        output += escapeHtml(resource.text.slice(position, index));
        const tag = match[0];
        const parsed = /^<\s*(\/?)\s*([a-z][\w:-]*)/i.exec(tag);
        const name = parsed?.[2].toLowerCase() ?? '';
        const closing = parsed?.[1] === '/';
        if (blockedTag) {
          output += escapeHtml(tag);
          if (closing && name === blockedTag) blockedTag = '';
        } else if (RAW_HTML_TAGS.has(name)) {
          output += escapeHtml(tag);
          if (!closing && !tag.endsWith('/>')) blockedTag = name;
        } else if (name === 'img' && !closing) {
          const src = /(?:\s)src\s*=\s*(?:"([^"]*)"|'([^']*)')(?=\s|\/?>)/i.exec(tag);
          const alt = /(?:\s)alt\s*=\s*(?:"([^"]*)"|'([^']*)')(?=\s|\/?>)/i.exec(tag);
          const label = escapeHtml(alt?.[1] ?? alt?.[2] ?? '');
          const reference = src?.[1] ?? src?.[2];
          const url = reference ? await assets.resolve(reference.replace(/&amp;/gi, '&')) : undefined;
          output += url ? `<img src="${escapeHtml(url)}" alt="${label}">` : `<span>${label}</span>`;
        } else if (SAFE_HTML_TAGS.has(name)) {
          output += `<${closing ? '/' : ''}${name}>`;
        } else {
          output += escapeHtml(tag);
        }
        position = index + tag.length;
      }
      output += escapeHtml(resource.text.slice(position));
      safeHtml.set(resource, output);
    }
    const metadata = frontmatter ? `<table><tbody>${frontmatter.pairs.map(pair => `<tr><td>${escapeHtml(pair.key)}</td><td>${escapeHtml(pair.value)}</td></tr>`).join('')}</tbody></table>\n\n` : '';
    return { html: metadata + parser.parser(tokens), dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}
