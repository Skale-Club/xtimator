import { Pencil } from 'lucide-react'
import { cn } from '@/lib/utils'

/** Editor chrome only: the enclosing control owns the accessible name/action. */
export function EditPencil({ className }: { className?: string }) {
  return <Pencil aria-hidden="true" focusable="false" data-edit-pencil className={cn('pointer-events-none size-3 shrink-0 text-current opacity-60 print:hidden', className)} />
}
