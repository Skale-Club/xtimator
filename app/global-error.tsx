"use client";

import * as Sentry from "@sentry/nextjs";
import { recoverFromStaleChunkError } from "@/lib/pwa/chunk-recovery";
import { useEffect, useLayoutEffect, useState } from "react";
import { emergencyCopy, emergencyLanguage, type EmergencyLanguage } from '@/lib/i18n/emergency-copy';

export default function GlobalError({
  error,
}: {
  error: Error & { digest?: string };
}) {
  const [language, setLanguage] = useState<EmergencyLanguage | null>(null);
  useLayoutEffect(() => {
    let cookie = '';
    let stored: string | null = null;
    try { cookie = document.cookie; } catch {}
    try { stored = localStorage.getItem('language'); } catch {}
    // The server cannot read localStorage. Resolve the preference once from
    // neutral markup before the emergency screen's first meaningful paint.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLanguage(emergencyLanguage(cookie, stored));
  }, []);
  useEffect(() => {
    Sentry.captureException(error);
    recoverFromStaleChunkError(error).catch(() => {});
  }, [error]);

  return (
    <html lang={language ?? 'en'}>
      <body style={{ margin: 0, fontFamily: 'system-ui, sans-serif' }}>
        <main style={{ minHeight: '100dvh', display: 'grid', placeContent: 'center', gap: 16, padding: 24, textAlign: 'center' }}>
          {language ? <>
            <h1>{emergencyCopy[language].title}</h1>
            <p>{emergencyCopy[language].detail}</p>
            {error.digest ? <p>{emergencyCopy[language].errorId}: {error.digest}</p> : null}
            <button type="button" onClick={() => window.location.reload()} style={{ padding: '12px 20px', cursor: 'pointer' }}>
              {emergencyCopy[language].retry}
            </button>
          </> : <span aria-hidden="true">…</span>}
        </main>
      </body>
    </html>
  );
}
