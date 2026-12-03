'use client'

import { localizedNotice } from '@/lib/i18n/localized-notice'
import { useState } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { createTextRecording } from '@/lib/actions/recording'
import { ArrowLeft, Loader2 } from 'lucide-react'
import type { ProjectDetail } from '@/lib/queries/project'
import { useTranslation } from '@/lib/i18n/use-translation'
import { useDedicatedGeneration } from './dedicated-generation-outcome'

interface TextDescribeProps {
  project: ProjectDetail
  companyId: string
  projectId: string
}

export function TextDescribe({ project, companyId, projectId }: TextDescribeProps) {
  const { t } = useTranslation()
  const router = useRouter()
  const [text, setText] = useState('')
  const { ready, isGenerating, checkingStatus, canResume, run } = useDedicatedGeneration({
    companyId, projectId, inputType: 'manual_text', router, t,
    vagueMessage: localizedNotice(t, 'Description too vague — please add more detail with specific tasks, materials, and quantities'),
    timeoutMessage: localizedNotice(t, 'Your description is saved. Check the estimate status again or open the project.'),
  })

  const handleTextGenerate = () => run(text.trim(), ({ attemptId, requestId }) =>
    createTextRecording(projectId, text.trim(), attemptId, { requestId }),
  )

  return (
    // h-full: the capture layout already is the visible area (it follows the
    // phone keyboard), so the Generate button never sits behind the keyboard.
    <div className="flex flex-col h-full bg-background">
      {/* Header */}
      <header className="flex items-center gap-3 px-4 h-14 border-b shrink-0">
        <Link
          href={`/projects/${projectId}`}
          className="flex items-center justify-center w-10 h-10 rounded-md hover:bg-muted transition-colors"
          aria-label={t('Back to project')}
        >
          <ArrowLeft className="w-5 h-5 text-foreground" />
        </Link>
        <span className="text-sm font-medium text-foreground truncate flex-1">
          {project.name}
        </span>
      </header>

      {/* Main content — Phase 71-08: glass card wrapper with primary CTA */}
      {/* The [html[data-keyboard=open]_&] classes compact the padding while typing so
          textarea + button fit above the keyboard on a small phone. */}
      <main className="flex-1 flex flex-col px-4 py-6 gap-6 min-h-0 [html[data-keyboard=open]_&]:py-2 [html[data-keyboard=open]_&]:gap-2">
        {/* Textarea wrapped in glass card */}
        <Card variant="glass" className="flex-1 flex flex-col min-h-0 px-6 mx-auto w-full max-w-2xl [html[data-keyboard=open]_&]:py-3 [html[data-keyboard=open]_&]:gap-2">
          <label htmlFor="job-description" className="block text-sm font-medium text-foreground">
            {t('Job Description')}
          </label>
          <textarea
            id="job-description"
            rows={12}
            minLength={10}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={t("Describe the job here | for example: 'Pressure wash the driveway and two-car garage, remove mold from the north-facing fascia boards, and seal all concrete surfaces. Approximately 1,800 sq ft total.'")}
            className="flex-1 min-h-[200px] [html[data-keyboard=open]_&]:min-h-[96px] w-full resize-none rounded-md border border-field-border bg-field px-4 py-3 text-sm leading-relaxed text-foreground hover:border-field-border-hover placeholder:text-field-placeholder focus-visible:outline-none focus-visible:border-[hsl(var(--primary))] focus-visible:shadow-glow-brand disabled:cursor-not-allowed disabled:opacity-50"
            disabled={!ready || isGenerating}
          />
        </Card>

        {/* Footer primary (gradient) CTA */}
        <div className="shrink-0 mx-auto w-full max-w-2xl">
          <Button
            onClick={handleTextGenerate}
            disabled={!ready || (!text.trim() && !canResume) || isGenerating}
            variant="primary"
            size="lg"
            className="w-full h-12 text-base font-semibold"
          >
            {isGenerating ? (
              <>
                <Loader2 className="w-5 h-5 mr-2 animate-spin" />
                {checkingStatus ? t('Checking estimate status…') : t('Saving & Generating…')}
              </>
            ) : (
              checkingStatus ? t('Check estimate status') : t('Save & Generate Estimate')
            )}
          </Button>
        </div>
      </main>
    </div>
  )
}
