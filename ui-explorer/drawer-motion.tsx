import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import '@/app/globals.css'
import { Dialog, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { BottomSheetCloseButton, BottomSheetContent, SheetGrabber } from '@/components/ui/bottom-sheet'
import { Sheet, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { ChatBubble } from '@/components/chat/chat-bubble'
import { ItemEditorSheet } from '@/components/workspace/estimate/item-editor-sheet'
import type { DocumentItem } from '@/lib/estimate/document/model'

// Local, fictional fixtures: the dedicated Vite server disables server actions.
// These use the production primitives, styles and chat, without an app session.
function DrawerMotionFixture() {
  const [open, setOpen] = useState(false)
  const [blocked, setBlocked] = useState(false)
  const [sideOpen, setSideOpen] = useState(false)
  const [bottomOpen, setBottomOpen] = useState(false)
  const [dark, setDark] = useState(false)
  const [longContent, setLongContent] = useState(false)
  const [item, setItem] = useState<DocumentItem | null>(null)
  return (
    <main className="min-h-dvh bg-background p-6 text-foreground">
      <h1 className="text-xl font-semibold">Drawer motion checks</h1>
      <div className="flex flex-wrap gap-4 py-6">
        <button onClick={() => { setDark(!dark); document.documentElement.classList.toggle('dark', !dark) }}>Toggle theme</button>
        <label><input type="checkbox" checked={blocked} onChange={event => setBlocked(event.target.checked)} /> Block closing</label>
        <label><input type="checkbox" checked={longContent} onChange={event => setLongContent(event.target.checked)} /> Long content</label>
        <button onClick={() => setItem({ id: 'motion-item', description: 'Motion check item', quantity: 2, unit: 'each', unit_price: 25, total: 50 })}>Open actual item editor</button>
        <Dialog open={open} onOpenChange={next => { if (next || !blocked) setOpen(next) }}>
          <DialogTrigger>Open shared drawer</DialogTrigger>
          <BottomSheetContent>
            <header data-sheet-drag="" className="flex shrink-0 touch-none items-center justify-between px-5 py-2">
              <DialogTitle>Shared drawer</DialogTitle>
              <BottomSheetCloseButton label="Close shared drawer" />
            </header>
            <DialogDescription className="px-5">Drag, resize, cancel or close.</DialogDescription>
            <div data-sheet-body="" className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-5" style={{ minHeight: 240 }}>
              <label className="flex flex-col gap-2">Draft<input className="rounded border p-3" placeholder="Keep this draft" /></label>
              <button className="mt-4 rounded border p-3">Header-safe action</button>
              <p data-testid="body-drag-target" className="py-4">Drag the body from here.</p>
              {longContent && Array.from({ length: 35 }, (_, index) => <p key={index} className="py-3">Scrollable content row {index + 1}</p>)}
            </div>
          </BottomSheetContent>
        </Dialog>
        <Sheet open={sideOpen} onOpenChange={setSideOpen}>
          <SheetTrigger>Open side drawer</SheetTrigger>
          <SheetContent side="right">
            <SheetTitle className="p-5">Side drawer</SheetTitle>
            <SheetDescription className="px-5">Desktop analytics-style surface.</SheetDescription>
          </SheetContent>
        </Sheet>
        <Sheet open={bottomOpen} onOpenChange={setBottomOpen}>
          <SheetTrigger>Open item drawer</SheetTrigger>
          <SheetContent side="bottom" showCloseButton={false} className="max-h-[92dvh] gap-0 overflow-y-auto bg-background p-0 backdrop-blur-none">
            <header data-sheet-drag="" className="touch-none">
              <SheetGrabber alwaysVisible />
              <div className="flex items-center justify-between px-5 py-2"><SheetTitle>Item drawer</SheetTitle><BottomSheetCloseButton label="Close item drawer" /></div>
            </header>
            <SheetDescription className="px-5">The item editor uses the Sheet primitive.</SheetDescription>
            <div className="p-5" style={{ height: 240 }}>Item details</div>
          </SheetContent>
        </Sheet>
      </div>
      <p data-testid="background">The background remains available around the chat.</p>
      <ItemEditorSheet item={item} editorKey="motion-item" onClose={() => setItem(null)} onUpdate={(field, value) => setItem(current => current ? { ...current, [field]: value } : null)} onDelete={() => setItem(null)} onDuplicate={() => {}} />
      <ChatBubble chatEnabled />
    </main>
  )
}

createRoot(document.getElementById('root')!).render(<DrawerMotionFixture />)
