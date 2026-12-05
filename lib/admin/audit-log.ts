import 'server-only'
import { headers } from 'next/headers'
import { resolveClientIp } from '@/lib/http/client-ip'
import { requireServiceClient } from '@/lib/supabase/service'

export type AuditAction =
  | 'integration.save'
  | 'integration.delete'
  | 'integration.test'
  | 'integration.ads_tracking'
  | 'ai_provider.set'
  | 'ai_provider.set_model'
  | 'ai_provider.set_transcription_model'
  | 'ai_provider.set_model_slot'
  | 'ai_provider.set_escalation'
  | 'company.set_model_override'
  | 'company.set_demo_quota'
  | 'company.byok_enabled'
  | 'company.byok_disabled'
  | 'company.feature_allowed'
  | 'company.handoff'
  | 'company.support_mode_start'
  | 'company.support_mode_end'
  | 'tier.force'
  | 'bonus_credits.grant'
  | 'credits.adjust'
  | 'credits.reconcile'
  | 'branding.save'
  | 'seo.save'
  | 'landing.save'
  | 'blog.create'
  | 'blog.update'
  | 'blog.delete'
  | 'blog.publish'
  | 'knowledge_entry.save'
  | 'knowledge_entry.delete'
  | 'legal.save'
  | 'admin.add'
  | 'admin.remove'
  | 'price_research.set'
  | 'billing_config.save'
  | 'plan_features.save'
  | 'saas_sales.save'
  | 'whatsapp.account.save'
  | 'whatsapp.welcome.reconcile'
  | 'whatsapp.sender.save'
  | 'whatsapp.sender.status'
  | 'whatsapp.sender.remove'
  | 'platform_event.toggle'
  | 'notification_template.save'
  | 'notification_template.test_send'
  // Auto-blog parity XT-12 — the automated blog changes what gets published
  // under the company's name without a human writing it, so every knob that
  // governs it is audited like the manual CRUD above.
  | 'blog_automation.settings'
  | 'blog_automation.generate_now'
  | 'blog_automation.draft_approved'
  | 'blog_automation.draft_rejected'
  | 'blog_automation.rss_source_added'
  | 'blog_automation.preview'
  | 'blog_automation.preview_saved'
  | 'blog_automation.rss_source_toggled'
  | 'blog_automation.rss_source_deleted'
  | 'blog_automation.telegram_settings'

interface LogParams {
  actorId: string
  actorEmail: string
  action: AuditAction
  targetType?: string | null
  targetId?: string | null
  metadata?: Record<string, unknown>
}

/**
 * Append one row to admin_audit_log. Best-effort — failures are logged but
 * never throw (we don't want a logging glitch to block an admin action).
 *
 * NEVER pass raw secrets through `metadata`. Use safe projections only:
 *   ✅ { last4: 'abc1' }
 *   ❌ { apiKey: 'sk_live_xxxxxx' }
 */
export async function logAdminAction(params: LogParams): Promise<void> {
  try {
    const svc = requireServiceClient()
    let ip: string | null = null
    let userAgent: string | null = null
    try {
      const h = await headers()
      // Quick task 260801-hh4: resolved through the same trusted-proxy-aware
      // helper the sign route uses (lib/http/client-ip.ts) instead of the
      // old first-XFF-entry logic, which was fully attacker-supplied. An
      // unparseable/absent value now records `null` rather than a
      // caller-chosen string — that is the intended change.
      ip = resolveClientIp(h)
      userAgent = h.get('user-agent') ?? null
    } catch {
      // headers() unavailable outside request scope — best-effort only
    }

    const { error } = await svc.from('admin_audit_log').insert({
      actor_id: params.actorId,
      actor_email: params.actorEmail,
      action: params.action,
      target_type: params.targetType ?? null,
      target_id: params.targetId ?? null,
      metadata: params.metadata ?? {},
      ip,
      user_agent: userAgent,
    })

    if (error) {
      console.warn('[admin_audit_log] insert failed:', error.message)
    }
  } catch (e) {
    console.warn('[admin_audit_log] unexpected error:', e instanceof Error ? e.message : String(e))
  }
}
