// lib/estimate/content-fingerprint.ts
//
// "The client signs exactly what they saw", enforced on the content itself.
//
// The estimate's content version (estimates.updated_at) only covers the estimate
// and its sections and items. The signed snapshot also freezes the company's
// Terms & Conditions, which live on the companies row and do not move that
// version: the owner could edit them while the client had the page open and the
// client would sign terms they never read.
//
// So the public page is rendered with a fingerprint of everything the snapshot
// will freeze, the client sends it back when signing, and the sign route
// recomputes it from fresh rows. A different value means the document changed
// after the page was rendered: the route answers 409 and the page asks the
// client to reload.
//
// Both sides hash the same review snapshot. When attachments exist, the
// committed evidence also binds the private archive ID, allocated only after
// the reviewed fingerprint has matched.
//
// Server only (node:crypto). Never import this from a client component.
import { createHash } from 'node:crypto'
import {
  buildSignedContentSnapshot,
  canonicalJsonStringify,
  SIGN_CONSENT_KEY,
  SIGN_CONSENT_STATEMENT,
  type SignedContentSnapshot,
  type SnapshotSourceEstimate,
  type SnapshotSourceSection,
} from '@/lib/estimate/signed-snapshot'
import type { SignedDocumentIdentity } from '@/lib/estimate/signing-identity'
import { getSigningConsent } from '@/lib/estimate/signing-consent'
import type { SignedEstimateAttachment } from '@/lib/estimate/signed-attachment-types'

/** The company columns the snapshot freezes. */
export interface SignableCompanyTerms {
  estimate_terms_enabled?: boolean | null
  estimate_terms_text?: string | null
}

/**
 * The snapshot a signature would freeze right now. The ONE builder shared by
 * the public page (fingerprint) and the sign route (fingerprint + stored
 * snapshot), so the two can never drift apart.
 */
export function buildSignableSnapshot(
  estimate: SnapshotSourceEstimate,
  sections: SnapshotSourceSection[],
  company: SignableCompanyTerms | null | undefined,
  identity?: SignedDocumentIdentity,
  attachments?: SignedEstimateAttachment[],
): SignedContentSnapshot {
  return buildSignedContentSnapshot(estimate, sections, {
    companyTerms: {
      enabled: !!company?.estimate_terms_enabled,
      text: company?.estimate_terms_text ?? null,
    },
    consent: identity
      ? getSigningConsent('estimate', identity.language)
      : { statement: SIGN_CONSENT_STATEMENT, key: SIGN_CONSENT_KEY },
    identity,
    attachments,
  })
}

/** SHA-256 (hex) over the canonical (sorted-key) serialization of a snapshot. */
export function fingerprintSignedContent(snapshot: SignedContentSnapshot): string {
  return createHash('sha256').update(canonicalJsonStringify(snapshot)).digest('hex')
}

/** Fingerprint of the content a signature would freeze right now. */
export function computeContentFingerprint(
  estimate: SnapshotSourceEstimate,
  sections: SnapshotSourceSection[],
  company: SignableCompanyTerms | null | undefined,
  identity?: SignedDocumentIdentity,
  attachments?: SignedEstimateAttachment[],
): string {
  return fingerprintSignedContent(buildSignableSnapshot(estimate, sections, company, identity, attachments))
}
