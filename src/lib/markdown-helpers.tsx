import type { ComponentType, ReactNode } from "react";

const PROTOCOL_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const IMAGE_RE = /(!\[[^\]]*\]\()((?!https?:\/\/|data:|\/)[^)]+)(\))/g;
const HTML_IMAGE_SRC_RE = /(<img\b[^>]*\bsrc=(['"]))((?!https?:\/\/|data:|\/)[^'"]+)(\2)/gi;

function resolveImagePath(src: string, basePath: string, baseDir: string | undefined, timestamp: number): string {
  const resolved = basePath.endsWith('/')
    ? basePath + src.replace(/^\.\//, '')
    : basePath + '/' + src.replace(/^\.\//, '');
  const baseDirParam = baseDir ? `&baseDir=${encodeURIComponent(baseDir)}` : '';
  return `/api/files/raw?path=${encodeURIComponent(resolved)}${baseDirParam}&_t=${timestamp}`;
}

export function resolveRelativeImagePaths(md: string, basePath: string, baseDir?: string): string {
  if (!basePath) return md;
  const t = Date.now();
  return md
    .replace(IMAGE_RE, (_match, prefix: string, src: string, suffix: string) =>
      `${prefix}${resolveImagePath(src, basePath, baseDir, t)}${suffix}`
    )
    .replace(HTML_IMAGE_SRC_RE, (_match, prefix: string, _quote: string, src: string, suffix: string) =>
      `${prefix}${resolveImagePath(src, basePath, baseDir, t)}${suffix}`
    );
}

export function isExternalUrl(href: string | undefined): boolean {
  if (!href) return false;
  return PROTOCOL_RE.test(href);
}

interface LinkProps
  extends React.AnchorHTMLAttributes<HTMLAnchorElement> {
  node?: import("hast").Element | undefined;
}

function SafeLink({ href, children, ...props }: LinkProps) {
  if (isExternalUrl(href)) {
    return (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className="font-medium text-primary underline"
        {...props}
      >
        {children as ReactNode}
      </a>
    );
  }
  return (
    <span className="underline" {...props}>
      {children as ReactNode}
    </span>
  );
}
SafeLink.displayName = "SafeLink";

interface ImgProps
  extends React.ImgHTMLAttributes<HTMLImageElement> {
  node?: import("hast").Element | undefined;
}

function NoDownloadImg({ src, alt, ...props }: ImgProps) {
  return (
    <span className="inline-block">
      <img
        className="max-w-full rounded-[4px]"
        alt={alt || ""}
        src={src}
        {...props}
      />
    </span>
  );
}
NoDownloadImg.displayName = "NoDownloadImg";

export { SafeLink, NoDownloadImg };
export type SafeLinkComponent = ComponentType<LinkProps>;
