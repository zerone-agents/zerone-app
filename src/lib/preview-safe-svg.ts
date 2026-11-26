import { DOMImplementation, DOMParser, XMLSerializer } from '@xmldom/xmldom';

const SVG_NS = 'http://www.w3.org/2000/svg';
const MAX_SVG_BYTES = 1024 * 1024;
const MAX_NODES = 10000;
const MAX_DEPTH = 64;
const ELEMENTS = new Set(['svg', 'g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'text', 'tspan', 'title', 'desc', 'defs', 'linearGradient', 'radialGradient', 'stop', 'clipPath', 'mask']);
const ATTRIBUTES = new Set(['id', 'x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'rx', 'ry', 'width', 'height', 'viewBox', 'preserveAspectRatio', 'd', 'points', 'fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit', 'stroke-dasharray', 'stroke-dashoffset', 'opacity', 'fill-opacity', 'stroke-opacity', 'fill-rule', 'clip-rule', 'transform', 'gradientUnits', 'gradientTransform', 'offset', 'stop-color', 'stop-opacity', 'clip-path', 'mask', 'font-family', 'font-size', 'font-weight', 'text-anchor', 'dominant-baseline', 'role', 'aria-label']);
const LOCAL_URL = /^url\(\s*#[a-z_][\w:.-]{0,100}\s*\)$/i;

function safeAttribute(name: string, value: string): boolean {
  if (!ATTRIBUTES.has(name) || value.length > 4096 || /[\\<>\x00-\x1f\x7f]/.test(value) || /\/\*|\*\//.test(value)) return false;
  if (name === 'id' && !/^[a-z_][\w:.-]{0,100}$/i.test(value)) return false;
  if (/(?:https?|file|data|javascript):|@import|expression\s*\(/i.test(value)) return false;
  if (/url\s*\(/i.test(value) && !LOCAL_URL.test(value.trim())) return false;
  return true;
}

/** Pure XML parsing with an explicit allowlist; never fetches or executes SVG content. */
export function sanitizePreviewSvg(source: string): string {
  if (new TextEncoder().encode(source).length > MAX_SVG_BYTES || /<!\s*(?:doctype|entity)\b|<\?xml-stylesheet\b/i.test(source)) {
    throw new Error('Unsupported SVG');
  }
  let invalid = false;
  const parser = new DOMParser({ errorHandler: { warning: () => { invalid = true; }, error: () => { invalid = true; }, fatalError: () => { invalid = true; } } });
  const document = parser.parseFromString(source, 'image/svg+xml');
  const root = document.documentElement;
  if (invalid || !root || root.localName !== 'svg' || (root.namespaceURI && root.namespaceURI !== SVG_NS)) throw new Error('Invalid SVG');
  const clean = new DOMImplementation().createDocument(SVG_NS, 'svg', null);
  let count = 0;
  const copy = (input: Element, output: Element, depth: number) => {
    if (++count > MAX_NODES || depth > MAX_DEPTH) throw new Error('SVG complexity limit exceeded');
    for (let i = 0; i < input.attributes.length; i++) {
      const attribute = input.attributes.item(i);
      if (!attribute || attribute.namespaceURI || !safeAttribute(attribute.name, attribute.value)) continue;
      output.setAttribute(attribute.name, attribute.value);
    }
    for (let child = input.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === 3 || child.nodeType === 4) {
        output.appendChild(clean.createTextNode(child.nodeValue ?? ''));
      } else if (child.nodeType === 1) {
        const element = child as Element;
        if (!ELEMENTS.has(element.localName) || (element.namespaceURI && element.namespaceURI !== SVG_NS)) continue;
        const next = clean.createElementNS(SVG_NS, element.localName);
        copy(element, next, depth + 1);
        output.appendChild(next);
      }
    }
  };
  copy(root, clean.documentElement, 0);
  return new XMLSerializer().serializeToString(clean);
}
