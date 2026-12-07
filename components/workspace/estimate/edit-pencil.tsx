import { Pencil } from 'lucide-react'
import { cn } from '@/lib/utils'

/** Editor chrome only: the enclosing control owns the accessible name/action.
 *  The pencil always sits AFTER (to the right of) what it edits, never before
 *  it: `order-last` moves it to the end of any flex row it lands in, so the
 *  text keeps its alignment with the lines around it (owner, 2026-12-07). */
export function EditPencil({ className }: { className?: string }) {
  return <Pencil aria-hidden="true" focusable="false" data-edit-pencil className={cn('pointer-events-none order-last size-3 shrink-0 text-current opacity-60 print:hidden', className)} />
}
