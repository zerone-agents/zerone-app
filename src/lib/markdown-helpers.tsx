import type { ComponentType, ReactNode } from "react";
import Image from "next/image";

const PROTOCOL_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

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

function NoDownloadImg({ src, alt }: ImgProps) {
  if (!src || typeof src !== 'string') return null;
  return (
    <Image
      src={src}
      alt={alt || ""}
      width={800}
      height={600}
      className="max-w-full rounded-[4px] h-auto"
      unoptimized
    />
  );
}
NoDownloadImg.displayName = "NoDownloadImg";

export { SafeLink, NoDownloadImg };
export type SafeLinkComponent = ComponentType<LinkProps>;
