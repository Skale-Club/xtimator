'use client'

import { useRef, useEffect, useId, useLayoutEffect, useState, useCallback } from 'react'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { shareText } from '@/lib/i18n/share-translations'
import { useTranslation } from '@/lib/i18n/use-translation'
import {
  PEN_WIDTH_CSS,
  SIGNATURE_EXPORT_HEIGHT,
  SIGNATURE_EXPORT_WIDTH,
  clientToCanvasPoint,
  computeBitmapSize,
  computeExportLayout,
  fitTransform,
  strokesBounds,
  transformStrokes,
  type Stroke,
} from '@/components/share/signature-geometry'

interface SignaturePadProps {
  signerName: string
  onSignerNameChange: (name: string) => void
  signerEmail: string
  onSignerEmailChange: (email: string) => void
  onSignatureChange: (dataUrl: string | null) => void
  brandColor?: string
}

type SignatureMethod = 'draw' | 'type'
const MAX_SIGNER_NAME_LENGTH = 200

/**
 * Render the strokes into a fresh, fixed-size (600x160, 3.75:1) PNG. The
 * signature is scaled uniformly to fit that frame, so the stored image has the
 * same aspect as the PDF signature box (150x40pt) on every device and is never
 * distorted, whatever size/shape the on-screen canvas was.
 */
function exportSignature(strokes: Stroke[]): string | null {
  const bounds = strokesBounds(strokes)
  if (!bounds) return null
  const out = document.createElement('canvas')
  out.width = SIGNATURE_EXPORT_WIDTH
  out.height = SIGNATURE_EXPORT_HEIGHT
  const ctx = out.getContext('2d')
  if (!ctx) return null
  const layout = computeExportLayout(bounds)
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, out.width, out.height)
  ctx.strokeStyle = '#111827'
  ctx.lineWidth = layout.lineWidth
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.setTransform(layout.scale, 0, 0, layout.scale, layout.offsetX, layout.offsetY)
  // setTransform scales the pen too; divide so the on-image width is lineWidth.
  ctx.lineWidth = layout.lineWidth / layout.scale
  for (const stroke of strokes) {
    if (stroke.length < 2) continue
    ctx.beginPath()
    ctx.moveTo(stroke[0].x, stroke[0].y)
    for (let i = 1; i < stroke.length; i++) ctx.lineTo(stroke[i].x, stroke[i].y)
    ctx.stroke()
  }
  return out.toDataURL('image/png')
}

function exportTypedSignature(canvas: HTMLCanvasElement, name: string): string | null {
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  const { width, height } = canvas
  // Prefer spaces as line breaks, and split long runs of characters to keep
  // the entire name in the bitmap. fillText also bounds unusually wide glyphs.
  const lines = (name.match(/.{1,48}(?:\s|$)|.{1,48}/gu) ?? [name]).map(line => line.trim()).filter(Boolean)
  const lineHeight = Math.min(56, (height - 24) / lines.length)
  const firstBaseline = (height - (lines.length - 1) * lineHeight) / 2
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, width, height)
  ctx.fillStyle = '#111827'
  ctx.font = `italic ${Math.floor(lineHeight * 0.8)}px serif`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  lines.forEach((line, index) => ctx.fillText(line, width / 2, firstBaseline + index * lineHeight, width - 32))
  return canvas.toDataURL('image/png')
}

export function SignaturePad({
  signerName,
  onSignerNameChange,
  signerEmail,
  onSignerEmailChange,
  onSignatureChange,
  brandColor = '#2563eb',
}: SignaturePadProps) {
  const { t, language } = useTranslation()
  const methodId = useId()
  const typedHelpId = `${methodId}-typed-help`
  const [method, setMethod] = useState<SignatureMethod>('draw')
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const typedCanvasRef = useRef<HTMLCanvasElement>(null)
  const [isEmpty, setIsEmpty] = useState(true)
  const typedName = signerName.trim()
  const showTypedPreview = typedName.length > 0 && typedName.length <= MAX_SIGNER_NAME_LENGTH
  // Completed and active strokes share the current canvas's CSS coordinates.
  // Keep the active stroke separate until pointer-up so a resize can transform
  // it independently, including the first point before any movement.
  const strokesRef = useRef<Stroke[]>([])
  const activeStroke = useRef<Stroke | null>(null)
  const activePointerId = useRef<number | null>(null)
  // Logical (CSS px) size the bitmap was last built for.
  const sizeRef = useRef({ width: 0, height: 0 })

  const onSignatureChangeRef = useRef(onSignatureChange)
  useLayoutEffect(() => {
    onSignatureChangeRef.current = onSignatureChange
  }, [onSignatureChange])

  useLayoutEffect(() => {
    if (method !== 'type') return
    const preview = typedCanvasRef.current
    // Publish the exact preview bitmap before the updated form can be submitted.
    onSignatureChangeRef.current(preview && showTypedPreview ? exportTypedSignature(preview, typedName) : null)
  }, [method, showTypedPreview, typedName])

  const paintStroke = useCallback((ctx: CanvasRenderingContext2D, stroke: Stroke) => {
    if (stroke.length < 2) return
    ctx.beginPath()
    ctx.moveTo(stroke[0].x, stroke[0].y)
    for (let i = 1; i < stroke.length; i++) ctx.lineTo(stroke[i].x, stroke[i].y)
    ctx.stroke()
  }, [])

  const repaint = useCallback(
    (canvas: HTMLCanvasElement) => {
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      const { width, height } = sizeRef.current
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, width, height)
      ctx.strokeStyle = '#111827'
      ctx.lineWidth = PEN_WIDTH_CSS
      ctx.lineCap = 'round'
      ctx.lineJoin = 'round'
      for (const stroke of strokesRef.current) paintStroke(ctx, stroke)
      if (activeStroke.current) paintStroke(ctx, activeStroke.current)
    },
    [paintStroke]
  )

  // Size the bitmap from the DISPLAYED size x devicePixelRatio (on mount and on
  // every resize), then scale the context by DPR so all drawing and pointer
  // math happens in CSS pixels. The old fixed 600x160 bitmap was shown at
  // w-full x 120px, i.e. stretched ~35% horizontally on a phone.
  //
  // Resize policy: PRESERVE. If the user already signed, the stored strokes are
  // re-fit into the new box with one uniform scale (no stretching, centered)
  // and redrawn, rather than wiping a signature the user just finished or
  // keeping a stale bitmap that no longer matches the box. Setting canvas.width
  // clears the bitmap, so the redraw is always required anyway.
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return

    let painted = false
    const sync = () => {
      const width = canvas.clientWidth
      const height = canvas.clientHeight
      if (width === 0 || height === 0) return
      const bitmap = computeBitmapSize(width, height, window.devicePixelRatio || 1)
      const prev = sizeRef.current
      const sizeChanged = prev.width !== width || prev.height !== height
      if (painted && !sizeChanged && canvas.width === bitmap.width && canvas.height === bitmap.height) return

      if (sizeChanged && prev.width > 0) {
        const transform = fitTransform(prev, { width, height })
        strokesRef.current = transformStrokes(strokesRef.current, transform)
        if (activeStroke.current) {
          const [resizedStroke] = transformStrokes([activeStroke.current], transform)
          activeStroke.current = resizedStroke
        }
      }
      sizeRef.current = { width, height }
      canvas.width = bitmap.width
      canvas.height = bitmap.height
      const ctx = canvas.getContext('2d')
      if (ctx) ctx.setTransform(bitmap.dpr, 0, 0, bitmap.dpr, 0, 0)
      repaint(canvas)
      painted = true
    }

    sync()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(sync)
    observer.observe(canvas)
    return () => observer.disconnect()
  }, [method, repaint])

  function pointFromEvent(canvas: HTMLCanvasElement, e: React.PointerEvent<HTMLCanvasElement>) {
    return clientToCanvasPoint(
      e.clientX,
      e.clientY,
      canvas.getBoundingClientRect(),
      sizeRef.current.width,
      sizeRef.current.height
    )
  }

  function startDraw(e: React.PointerEvent<HTMLCanvasElement>) {
    if (activePointerId.current !== null) return // ignore a second finger
    if (e.pointerType === 'mouse' && e.button !== 0) return
    const canvas = canvasRef.current
    if (!canvas) return
    e.preventDefault()
    // preventDefault stops the tap from moving focus, so on iOS the keyboard would
    // stay up over the signature box. Drop the focused name/email field explicitly.
    const focused = document.activeElement
    if (focused instanceof HTMLElement && focused !== canvas && focused !== document.body) focused.blur()
    try {
      canvas.setPointerCapture(e.pointerId)
    } catch {
      // not fatal — move/up still arrive while the pointer stays over the canvas
    }
    activePointerId.current = e.pointerId
    activeStroke.current = [pointFromEvent(canvas, e)]
  }

  function draw(e: React.PointerEvent<HTMLCanvasElement>) {
    if (activePointerId.current !== e.pointerId) return
    const canvas = canvasRef.current
    const stroke = activeStroke.current
    if (!canvas || !stroke) return
    e.preventDefault()
    const point = pointFromEvent(canvas, e)
    const last = stroke[stroke.length - 1]
    stroke.push(point)
    // Withhold the prior export while an additional stroke is in progress.
    if (stroke.length === 2) {
      setIsEmpty(false)
      if (strokesRef.current.length > 0) onSignatureChangeRef.current(null)
    }
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.beginPath()
    ctx.moveTo(last.x, last.y)
    ctx.lineTo(point.x, point.y)
    ctx.stroke()
  }

  function endDraw(e: React.PointerEvent<HTMLCanvasElement>) {
    if (activePointerId.current !== e.pointerId) return
    const canvas = canvasRef.current
    const stroke = activeStroke.current
    activePointerId.current = null
    activeStroke.current = null
    if (!canvas || !stroke || stroke.length < 2) return
    strokesRef.current.push(stroke)
    onSignatureChangeRef.current(exportSignature(strokesRef.current))
  }

  function clearSignature() {
    const canvas = canvasRef.current
    strokesRef.current = []
    activeStroke.current = null
    activePointerId.current = null
    if (canvas) repaint(canvas)
    setIsEmpty(true)
    onSignatureChange(null)
  }

  function changeMethod(next: SignatureMethod) {
    activePointerId.current = null
    activeStroke.current = null
    setIsEmpty(strokesRef.current.length === 0)
    setMethod(next)
    onSignatureChange(next === 'draw' ? exportSignature(strokesRef.current) : null)
  }

  return (
    <div className="space-y-4">
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">{t('Signature method')}</legend>
        <div className="flex flex-wrap gap-4">
          <label className="inline-flex min-h-9 cursor-pointer items-center gap-2 text-sm">
            <input
              type="radio"
              name={methodId}
              value="draw"
              checked={method === 'draw'}
              onChange={() => changeMethod('draw')}
              className="size-4 accent-primary"
            />
            {shareText(language, 'Draw')}
          </label>
          <label className="inline-flex min-h-9 cursor-pointer items-center gap-2 text-sm">
            <input
              type="radio"
              name={methodId}
              value="type"
              checked={method === 'type'}
              onChange={() => changeMethod('type')}
              className="size-4 accent-primary"
            />
            {shareText(language, 'Type')}
          </label>
        </div>
      </fieldset>
      <div className="space-y-2">
        <Label htmlFor="signer-name">{t('Your full name')}</Label>
        <Input
          id="signer-name"
          placeholder="John Smith"
          autoComplete="name"
          maxLength={MAX_SIGNER_NAME_LENGTH}
          aria-describedby={method === 'type' ? typedHelpId : undefined}
          autoCapitalize="words"
          enterKeyHint="next"
          onKeyDown={(e) => {
            // Enter moves to the next field instead of doing nothing (there is no form).
            if (e.key === 'Enter') {
              e.preventDefault()
              document.getElementById('signer-email')?.focus()
            }
          }}
          value={signerName}
          onChange={(e) => onSignerNameChange(e.target.value)}
        />
      </div>

      <div className="space-y-2">
        <Label htmlFor="signer-email">{t('Email (optional)')}</Label>
        <Input
          type="email"
          id="signer-email"
          placeholder="john@example.com"
          autoComplete="email"
          autoCapitalize="none"
          spellCheck={false}
          inputMode="email"
          enterKeyHint="done"
          onKeyDown={(e) => {
            // Done closes the keyboard so the signature box and Sign button come into view.
            if (e.key === 'Enter') {
              e.preventDefault()
              e.currentTarget.blur()
            }
          }}
          value={signerEmail}
          onChange={(e) => onSignerEmailChange(e.target.value)}
        />
      </div>

      {method === 'type' ? (
        <div className="space-y-2">
          <p id={typedHelpId} className="text-sm">{t('Your typed name will be used as your signature.')}</p>
          {showTypedPreview ? (
            <canvas
              ref={typedCanvasRef}
              width={SIGNATURE_EXPORT_WIDTH}
              height={SIGNATURE_EXPORT_HEIGHT}
              role="img"
              aria-label={`${t('Typed signature preview')} · ${typedName}`}
              className="block h-auto w-full rounded-[var(--radius-md)] border border-border bg-white"
            />
          ) : (
            <p className="text-xs text-muted-foreground">{t('Enter your full name to preview your signature.')}</p>
          )}
        </div>
      ) : (
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <Label>{t('Signature')}</Label>
            {!isEmpty && (
              <button
                type="button"
                onClick={clearSignature}
                className="text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
              >
                {t('Clear')}
              </button>
            )}
          </div>
          <div
            className="rounded-[var(--radius-md)] border-2 border-dashed overflow-hidden bg-white"
            style={{ borderColor: isEmpty ? 'hsl(var(--border))' : brandColor }}
          >
            <canvas
              ref={canvasRef}
              data-no-drawer-drag=""
              // Displayed size is CSS-only (the effect above sizes the bitmap to
              // match). h-40 = 160px: comfortable for a finger on phones and
              // still >= 140px on desktop.
              className="block h-40 w-full touch-none cursor-crosshair"
              onPointerDown={startDraw}
              onPointerMove={draw}
              onPointerUp={endDraw}
              onPointerCancel={endDraw}
            />
          </div>
          {isEmpty && (
            <p className="text-xs text-muted-foreground">
              {t('Draw your signature above using your finger or mouse.')}
            </p>
          )}
        </div>
      )}
    </div>
  )
}
