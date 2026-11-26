export type PreviewPluginName =
  | 'image' | 'pdf' | 'office' | 'html' | 'text' | 'video' | 'audio' | 'epub' | 'xps'
  | 'ofd' | 'archive' | 'email' | 'drawing' | 'xmind' | 'cad' | 'model3d'
  | 'gis' | 'asset' | 'fallback';

const PLUGINS: PreviewPluginName[] = [
  'image', 'pdf', 'office', 'html', 'text', 'video', 'audio', 'epub', 'xps', 'ofd',
  'archive', 'email', 'drawing', 'xmind', 'cad', 'model3d', 'gis', 'asset', 'fallback',
];

// GIS and several 3D loaders fetch remote resources. EPUB chapters and email
// HTML also retain remote image URLs; legacy Word HTML and HLS playlists have similar risks.
const NETWORKED_EXTENSIONS = new Set(['epub', 'eml', 'msg', 'mbox', 'doc', 'dot', 'm3u8', 'geojson', 'topojson', 'kml', 'kmz', 'gpx', 'shp', 'gltf', 'glb', 'obj', 'fbx', 'dae', '3mf', '3ds', 'usd', 'usda', 'usdc', 'usdz', 'wrl', 'vrml']);
const NETWORKED_MIMES = new Set(['application/epub+zip', 'application/x-epub+zip', 'message/rfc822', 'application/vnd.ms-outlook', 'application/mbox', 'application/msword', 'application/vnd.apple.mpegurl', 'application/x-mpegurl', 'application/mpegurl', 'application/geo+json', 'application/vnd.geo+json', 'application/topo+json', 'application/vnd.google-earth.kml+xml', 'application/vnd.google-earth.kmz', 'application/gpx+xml', 'model/gltf+json', 'model/gltf-binary', 'model/obj', 'model/vnd.collada+xml', 'model/3mf', 'model/3ds', 'model/vnd.usd', 'model/vnd.usdz+zip', 'model/vrml', 'application/vnd.autodesk.fbx']);

export function requiresOfflineFallback(extension: string, mimeType: string): boolean {
  return NETWORKED_EXTENSIONS.has(extension.toLowerCase()) || NETWORKED_MIMES.has(mimeType.toLowerCase());
}

/** Match CSV as a spreadsheet while preserving Markdown/MDX text rendering. */
export function getPreviewPluginOrder(fileName: string): PreviewPluginName[] {
  const order = [...PLUGINS];
  if (/\.mdx?$/i.test(fileName)) {
    const text = order.indexOf('text');
    order.splice(text, 1);
    order.splice(order.indexOf('office'), 0, 'text');
  }
  return order;
}
