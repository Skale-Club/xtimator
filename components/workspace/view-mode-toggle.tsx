'use client'

import { useAppTranslation } from '@/lib/i18n/use-translation'
import { T } from '@/components/i18n/t'
import { StretchHorizontal, FileStack } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import type { EstimateViewMode } from '@/components/workspace/estimate/estimate-floating-actions'

interface ViewModeToggleProps {
  mode?: EstimateViewMode
  onModeChange?: (mode: EstimateViewMode) => void
}

export function ViewModeToggle({ mode, onModeChange }: ViewModeToggleProps) {
  const { t } = useAppTranslation()
  if (mode === undefined) return null
  return (
    <TooltipProvider delayDuration={300}>
      <div role="group" aria-label={t('Document view mode')}
        className="hidden lg:inline-flex items-center gap-0.5 rounded-full border border-border bg-muted/40 p-0.5">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-pressed={mode === 'width'} aria-label={t('Full width view')}
              onClick={() => onModeChange?.('width')}
              className={cn('rounded-full', mode === 'width'
                ? 'bg-background text-primary shadow-sm'
                : 'text-muted-foreground hover:text-foreground hover:bg-background/50')}>
              <StretchHorizontal className="h-4 w-4" />
            </Button>
          </TooltipTrigger>
          <TooltipContent><T text={"Full width"} /></TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-pressed={mode === 'page'} aria-label={t('Paginated view')}
              onClick={() => onModeChange?.('page')}
              className={cn('rounded-full', mode === 'page'
                ? 'bg-background text-primary shadow-sm'
                : 'text-muted-foreground hover:text-foreground hover:bg-background/50')}>
              <FileStack className="h-4 w-4" />
            </Button>
          </TooltipTrigger>
          <TooltipContent><T text={"Paginated (PDF preview)"} /></TooltipContent>
        </Tooltip>
      </div>
    </TooltipProvider>
  )
}
