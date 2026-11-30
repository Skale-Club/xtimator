import { useMemo, type ComponentProps } from 'react';

type LinkProps = Omit<ComponentProps<'a'>, 'href'> & {
  href: string | { pathname?: string };
  prefetch?: boolean | null;
  replace?: boolean;
  scroll?: boolean;
  onNavigate?: unknown;
};

export function Link({
  href,
  prefetch: _prefetch,
  replace: _replace,
  scroll: _scroll,
  onNavigate: _onNavigate,
  ...props
}: LinkProps) {
  return <a {...props} href="#" data-preview-href={typeof href === 'string' ? href : href.pathname} />;
}

type ImageProps = Omit<ComponentProps<'img'>, 'src'> & {
  src: string | { src: string };
  fill?: boolean;
  priority?: boolean;
  unoptimized?: boolean;
  placeholder?: string;
  blurDataURL?: string;
  loader?: unknown;
};

export function Image({
  src,
  fill,
  priority,
  unoptimized: _unoptimized,
  placeholder: _placeholder,
  blurDataURL: _blurDataURL,
  loader: _loader,
  style,
  loading,
  alt,
  ...props
}: ImageProps) {
  const path = typeof src === 'string' ? src : src.src;
  const allowed = /^(?:\/(?![\\/])|data:image\/|blob:)/i.test(path);
  if (!allowed) return null;

  return (
    <img
      {...props}
      src={path}
      alt={alt}
      loading={priority ? 'eager' : loading}
      style={fill ? { position: 'absolute', inset: 0, width: '100%', height: '100%', ...style } : style}
    />
  );
}

export function usePathname() {
  return window.location.pathname;
}

export function useSearchParams() {
  const search = window.location.search;
  return useMemo(() => new URLSearchParams(search), [search]);
}

const ignoreNavigation = () => {};
const router = {
  push: ignoreNavigation,
  replace: ignoreNavigation,
  prefetch: ignoreNavigation,
  refresh: ignoreNavigation,
  back: ignoreNavigation,
  forward: ignoreNavigation,
};

export function useRouter() {
  return router;
}

export function redirect(): never {
  throw new Error('This preview attempted to navigate.');
}

export function notFound(): never {
  throw new Error('This fixture requires the application route.');
}
