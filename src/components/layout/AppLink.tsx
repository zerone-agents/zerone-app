'use client';

import type { AnchorHTMLAttributes, MouseEvent } from 'react';
import { useAppRouter } from '@/hooks/useAppRouter';

export interface AppLinkProps extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'> {
  href: string;
  replace?: boolean;
  onNavigate?: () => void;
}

/** Internal link that routes through the same confirmation boundary as router.push. */
export function AppLink({
  href,
  replace = false,
  onNavigate,
  onClick,
  target,
  download,
  ...props
}: AppLinkProps) {
  const router = useAppRouter();
  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event);
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if ((target && target !== '_self') || download !== undefined) return;
    const nextUrl = new URL(href, window.location.href);
    if (nextUrl.origin !== window.location.origin) return;
    event.preventDefault();
    const accepted = replace ? router.replace(href) : router.push(href);
    if (accepted) onNavigate?.();
  };

  return <a {...props} href={href} target={target} download={download} onClick={handleClick} />;
}
