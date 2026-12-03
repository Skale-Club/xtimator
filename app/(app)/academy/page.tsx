import Link from 'next/link'
import { GraduationCap } from 'lucide-react'
import { getAuthClaims } from '@/lib/queries/auth'
import { getCatalogForLanguage } from '@/lib/academy/catalog'
import { DEFAULT_UI_LANGUAGE } from '@/lib/i18n/locale-config'
import { readRequestUiLanguage } from '@/lib/i18n/request-locale'
import { RequestLocaleContent } from '@/lib/i18n/language-context'
import { getUserProgress, summariseCourse } from '@/lib/academy/progress'
import { PageHeading } from '@/components/app-shell/page-heading'
import { T } from '@/components/i18n/t'
import { CourseLanguageNotice } from '@/components/academy/course-language-notice'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { CourseProgress } from '@/components/academy/course-progress'

export default async function AcademyPage() {
  const claims = await getAuthClaims()
  const requested = await readRequestUiLanguage() ?? DEFAULT_UI_LANGUAGE
  const [{ courses }, progress] = await Promise.all([
    getCatalogForLanguage(requested),
    getUserProgress(claims?.sub as string),
  ])

  return (
    <div className="mx-auto w-full max-w-5xl space-y-6">
      <div className="space-y-1">
        <PageHeading>
          <T>Academy</T>
        </PageHeading>
        <p className="text-sm text-muted-foreground">
          <T>Short lessons that show you how to get the most out of the app.</T>
        </p>
      </div>

      <RequestLocaleContent language={requested}>
        <div className="grid gap-4 sm:grid-cols-2">
          {courses.map((course) => {
            const summary = summariseCourse(course, progress)
            const done = summary.nextLessonId === null
            const target = summary.nextLessonId ?? course.lessons[0]?.id
            return (
              <Card key={course.id} variant="glass" className="gap-4 p-5">
                <div className="flex items-start gap-3">
                  <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-full gradient-brand text-white">
                    <GraduationCap className="size-5" aria-hidden />
                  </span>
                  <div className="min-w-0 space-y-1">
                    <CourseLanguageNotice language={course.language} />
                    <h2 className="text-lg font-semibold leading-snug">
                      <Link href={`/academy/${course.id}`} lang={course.language} className="hover:underline">
                        {course.title}
                      </Link>
                    </h2>
                    {course.description && (
                      <p lang={course.language} className="text-sm text-muted-foreground">{course.description}</p>
                    )}
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between text-xs text-muted-foreground">
                    <span>
                      {summary.total} <T>{summary.total === 1 ? 'lesson' : 'lessons'}</T>
                    </span>
                    <span className="tabular-nums">{summary.percent}%</span>
                  </div>
                  <CourseProgress value={summary.percent} />
                </div>

                <Button
                  variant={summary.started && !done ? 'primary' : 'outline'}
                  asChild
                  className="self-start"
                >
                  <Link href={target ? `/academy/${course.id}/${target}` : `/academy/${course.id}`}>
                    <T>{done ? 'Review' : summary.started ? 'Continue' : 'Start'}</T>
                  </Link>
                </Button>
              </Card>
            )
          })}
        </div>
      </RequestLocaleContent>
    </div>
  )
}
