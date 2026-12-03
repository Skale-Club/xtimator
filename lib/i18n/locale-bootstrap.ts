import {
  ENGLISH_STATIC_ROUTE_PATTERN,
  UI_LANGUAGE_BOOTSTRAP_ATTRIBUTE,
  UI_LANGUAGE_COOKIE,
  UI_LANGUAGE_COOKIE_ATTRIBUTES,
  UI_LANGUAGE_STORAGE_KEY,
} from './locale-config'

export const uiLanguageBootstrapStyle =
  `html[${UI_LANGUAGE_BOOTSTRAP_ATTRIBUTE}] body { visibility: hidden; opacity: 0 }`

// The parser runs this in <head> only if the server received no valid locale.
// A legacy non-English preference needs a fresh response for server-only UI as
// well as client components. If the cookie cannot round-trip, hydration uses
// the in-memory preference and reveals the page without another reload.
export const uiLanguageBootstrapScript = `(() => {
  if (${ENGLISH_STATIC_ROUTE_PATTERN}.test(location.pathname)) return;
  const valid = value => value === 'en' || value === 'pt' || value === 'es';
  const cookie = () => document.cookie.match(/(?:^|;\\s*)${UI_LANGUAGE_COOKIE}=([^;]*)/)?.[1];
  try {
    const current = cookie();
    if (valid(current)) {
      if (current !== 'en') document.documentElement.setAttribute('${UI_LANGUAGE_BOOTSTRAP_ATTRIBUTE}', '');
      return;
    }
  } catch {}
  let legacy;
  try { legacy = localStorage.getItem('${UI_LANGUAGE_STORAGE_KEY}'); } catch {}
  if (!valid(legacy) || legacy === 'en') return;
  document.documentElement.setAttribute('${UI_LANGUAGE_BOOTSTRAP_ATTRIBUTE}', '');
  try {
    document.cookie = '${UI_LANGUAGE_COOKIE}=' + legacy + '; ${UI_LANGUAGE_COOKIE_ATTRIBUTES}' +
      (location.protocol === 'https:' ? '; Secure' : '');
    if (cookie() === legacy) location.reload();
  } catch {}
})();`
