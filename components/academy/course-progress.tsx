'use client'

import { Progress } from '@/components/ui/progress'
import { useTranslation } from '@/lib/i18n/use-translation'

export function CourseProgress({ value }: { value: number }) {
  const { t } = useTranslation()
  return <Progress value={value} aria-label={t('Course progress')} />
}
