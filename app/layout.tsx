import type { Metadata, Viewport } from "next"
import { Inter, Lora } from "next/font/google"
import { ThemeProvider } from "next-themes"
import { Toaster } from "@/components/ui/sonner"
import { getBranding } from "@/lib/platform-config"
import { AppLanguageProvider } from "@/lib/i18n/app-language-provider"
import { uiLanguageBootstrapScript, uiLanguageBootstrapStyle } from "@/lib/i18n/locale-bootstrap"
import { DEFAULT_UI_LANGUAGE } from "@/lib/i18n/locale-config"
import { readRequestUiLanguage } from "@/lib/i18n/request-locale"
import { SuppressWarnings } from "@/components/app-shell/suppress-warnings"
import { canonicalUrl, createPublicMetadata } from "@/lib/seo/metadata"
import "./globals.css"

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-inter",
})

// Modern estimate template serif (matches the Lora used by the Modern PDF).
const lora = Lora({
  subsets: ["latin"],
  weight: ["400", "700"],
  display: "swap",
  variable: "--font-lora",
})

export const viewport: Viewport = {
  themeColor: [
    { media: '(prefers-color-scheme: dark)',  color: '#0a0a0f' },
    { media: '(prefers-color-scheme: light)', color: '#ffffff' },
  ],
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  // Android Chrome: the keyboard resizes the layout viewport (dvh, fixed and
  // centred surfaces follow it). iOS ignores this; lib/visual-viewport.ts and
  // the html[data-keyboard] rules in globals.css cover it there.
  interactiveWidget: 'resizes-content',
}

export async function generateMetadata(): Promise<Metadata> {
  const b = await getBranding()
  const title = b.siteTitle ?? b.appName
  const description =
    b.metaDescription ??
    'Create professional AI-powered estimates for service businesses in minutes.'
  const publicMetadata = createPublicMetadata({
    title,
    description,
    pathname: '/',
    siteName: b.appName,
    imageUrl: b.ogImageUrl,
    imageAlt: `${b.appName} — professional AI estimates in minutes`,
  })
  const facebookAppId = process.env.NEXT_PUBLIC_FACEBOOK_APP_ID?.trim()
  return {
    ...publicMetadata,
    metadataBase: new URL(canonicalUrl('/')),
    title: {
      default: title,
      template: `%s | ${title}`,
    },
    ...(facebookAppId ? { other: { 'fb:app_id': facebookAppId } } : {}),
    // Icons are intentionally NOT set here. The dynamic app/icon.tsx (favicon)
    // and app/apple-icon.tsx (apple-touch-icon) routes are the single source of
    // truth: both composite the real brand mark (DB favicon/logo) over a solid
    // dark background, so every tab/home-screen icon is always the DB logo and
    // always dark. Setting `icons.icon` here would ALSO emit a second, competing
    // rel=icon link tag pointing at the raw (background-less) logo and let the
    // browser pick the wrong one.
  }
}

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode
}>) {
  const initialLanguage = await readRequestUiLanguage()
  return (
    <html
      lang={initialLanguage ?? DEFAULT_UI_LANGUAGE}
      translate="no"
      className={`${inter.variable} ${lora.variable} h-full antialiased`}
      suppressHydrationWarning
    >
      <head>
        {initialLanguage === null && (
          <>
            <style>{uiLanguageBootstrapStyle}</style>
            <script dangerouslySetInnerHTML={{ __html: uiLanguageBootstrapScript }} />
          </>
        )}
        {/* Xtimator owns translation through LanguageProvider. Browser
            translation mutates React-owned text nodes and can make React's
            navigation cleanup throw removeChild NotFoundError (XTIMATOR-6). */}
        <meta name="google" content="notranslate" />
        <meta name="mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
      </head>
      <body className="min-h-full flex flex-col">
        <SuppressWarnings />
        <ThemeProvider
          attribute="class"
          defaultTheme="dark"
          disableTransitionOnChange
        >
          <AppLanguageProvider initialLanguage={initialLanguage}>
            {children}
            <Toaster />
          </AppLanguageProvider>
        </ThemeProvider>
      </body>
    </html>
  )
}
