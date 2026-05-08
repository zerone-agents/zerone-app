import type { ComponentType, ReactNode } from "react";
import rehypeRaw from "rehype-raw";
import rehypeSanitize from "rehype-sanitize";

export const safeRehypePlugins: import("unified").PluggableList = [
  rehypeRaw,
  [rehypeSanitize, {}],
];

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

function NoDownloadImg({ ...props }: ImgProps) {
  return (
    <span className="inline-block">
      <img
        className="max-w-full rounded-[4px]"
        data-streamdown="image"
        alt=""
        {...props}
      />
    </span>
  );
}
NoDownloadImg.displayName = "NoDownloadImg";

export { SafeLink, NoDownloadImg };
export type SafeLinkComponent = ComponentType<LinkProps>;
