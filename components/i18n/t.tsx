'use client'

import { useTranslation } from '@/lib/i18n/use-translation'

/**
 * <T>...</T> — inline translation helper for use inside server components.
 *
 * The provider receives the server-resolved language. This component is also
 * pre-rendered on the server with the same synchronous catalog as hydration.
 *
 * Single string-child only. For a sentence with a changing part, pass a
 * template with `{name}` placeholders and the `values` to fill them: the
 * TEMPLATE is what gets translated (and can live in the static dictionary),
 * so the sentence translates once instead of once per distinct value.
 *
 * Examples:
 *   <T>Welcome back</T>
 *   <T text="Up to {count} photos per estimate." values={{ count: 20 }} />
 */
type Values = Record<string, string | number>

type Props =
  | { children: string; text?: never; values?: Values }
  | { text: string; children?: never; values?: Values }

export function T(props: Props) {
  const { t } = useTranslation()
  const source = 'text' in props && props.text !== undefined ? props.text : props.children
  return <>{t(source as string, props.values)}</>
}
