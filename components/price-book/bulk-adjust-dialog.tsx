'use client'

import { localizedNotice } from '@/lib/i18n/localized-notice'
import { useEffect, useMemo, useTransition } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { BottomSheetCloseButton, BottomSheetContent } from '@/components/ui/bottom-sheet'
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { bulkAdjustSchema, type BulkAdjustFormValues } from '@/lib/schemas/price-book'
import { bulkAdjustPriceBookFolder } from '@/lib/actions/price-book'
import type { PriceBookItem } from '@/lib/queries/price-book'
import { formatMoney } from '@/lib/money/currency'
import { useTranslation } from '@/lib/i18n/use-translation'

interface BulkAdjustDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  folderId: string | null
  folderName: string
  items: PriceBookItem[]
}

export function BulkAdjustDialog({
  open,
  onOpenChange,
  folderId,
  folderName,
  items,
}: BulkAdjustDialogProps) {
  const router = useRouter()
  const { t } = useTranslation()
  const [isPending, startTransition] = useTransition()

  const form = useForm<BulkAdjustFormValues>({
    resolver: zodResolver(bulkAdjustSchema) as any,
    defaultValues: { adjustmentPercent: 0 },
  })

  // Pitfall 6: Reset form when dialog opens — prevent stale % from prior folder session
  useEffect(() => {
    if (open) {
      form.reset({ adjustmentPercent: 0 })
    }
  }, [open, form])

  const adjustmentPercent = form.watch('adjustmentPercent')

  // Pitfall 4: Guard for 0 / empty — show empty preview, not rows with identical prices
  const preview = useMemo(() => {
    if (!adjustmentPercent || adjustmentPercent === 0) return []
    return items.map((item) => ({
      id: item.id,
      name: item.name,
      currentPrice: item.unit_price,
      currencyCode: item.currency_code,
      // D-04 rounding — matches server-side formula exactly
      newPrice: Math.round(item.unit_price * (1 + adjustmentPercent / 100) * 100) / 100,
    }))
  }, [items, adjustmentPercent])

  const isPositive = (adjustmentPercent ?? 0) > 0

  function onSubmit(values: BulkAdjustFormValues) {
    startTransition(async () => {
      const result = await bulkAdjustPriceBookFolder(folderId, values.adjustmentPercent)
      if ('error' in result) {
        // Pitfall 5: stay open on error
        toast.error(localizedNotice(t, result.error))
        return
      }
      toast.success(localizedNotice(t, result.data.updated === 1 ? 'Updated {count} item' : 'Updated {count} items', { count: result.data.updated }))
      // Pitfall 5: close THEN refresh
      onOpenChange(false)
      router.refresh()
    })
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <BottomSheetContent desktopClassName="sm:max-w-lg">
        <DialogHeader
          data-sheet-drag=""
          className="flex shrink-0 touch-none flex-row items-center justify-between gap-3 pl-5 pr-3 pt-1 pb-1 text-left sm:px-6 sm:pt-5"
        >
          <DialogTitle className="min-w-0 break-words text-[19px] leading-tight font-semibold tracking-tight">{t('Adjust prices')} | {folderName}</DialogTitle>
          <BottomSheetCloseButton label={t('Close')} />
        </DialogHeader>

        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="flex min-h-0 flex-1 flex-col">
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-5 py-4 sm:px-6">
            <DialogDescription>
              {t('Apply a percentage increase or decrease to every item in this category.')}
            </DialogDescription>
            {/* % Input */}
            <FormField
              control={form.control}
              name="adjustmentPercent"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('Adjustment %')}</FormLabel>
                  <FormControl>
                    <Input
                      type="number"
                      step="0.1"
                      placeholder={t('+10 or -5')}
                      value={field.value ?? ''}
                      onChange={(e) => field.onChange(e.target.value)}
                      onBlur={field.onBlur}
                      name={field.name}
                      ref={field.ref}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            {/* Live Preview Table */}
            {preview.length > 0 && (
              <div className="rounded-md border max-h-64 overflow-y-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t('Item')}</TableHead>
                      <TableHead>{t('Current Price')}</TableHead>
                      <TableHead>{t('New Price')}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {preview.map((row) => (
                      <TableRow key={row.id}>
                        <TableCell className="font-medium">{row.name}</TableCell>
                        <TableCell className="text-muted-foreground">
                          {formatMoney(row.currentPrice, row.currencyCode)}
                        </TableCell>
                        <TableCell
                          className={
                            isPositive
                              ? 'text-green-600 dark:text-green-400 font-medium'
                              : 'text-red-600 dark:text-red-400 font-medium'
                          }
                        >
                          {formatMoney(row.newPrice, row.currencyCode)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}

            </div>

            {/* Footer */}
            <div className="flex shrink-0 justify-end gap-2 border-t bg-background px-5 py-3 sm:px-6">
              <Button
                type="button"
                variant="outline"
                onClick={() => onOpenChange(false)}
                disabled={isPending}
              >
                {t('Cancel')}
              </Button>
              <Button
                type="submit"
                disabled={
                  isPending ||
                  !adjustmentPercent ||
                  adjustmentPercent === 0
                }
              >
                {isPending ? t('Applying...') : `${t('Apply to')} ${items.length} ${t('items')}`}
              </Button>
            </div>
          </form>
        </Form>
      </BottomSheetContent>
    </Dialog>
  )
}
