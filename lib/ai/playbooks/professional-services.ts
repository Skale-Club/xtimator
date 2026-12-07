import type { ProfessionalServicesPlaybook } from './types'

export const DIGITAL_MARKETING_INDUSTRY = 'Digital Marketing & Website Development'

export const PROFESSIONAL_SERVICE_SCOPE =
  'Scope the digital services the company will deliver. A client’s industry (such as plumbing or landscaping) is context for the website or campaign. Include only requested deliverables, features, page counts, revisions and integrations. Surface missing details that materially affect the scope. Separate one-time project work from requested recurring services and third-party costs such as hosting, licenses and ad spend. If those charges were not requested, leave them outside the quoted scope.'

export const professionalServices: ProfessionalServicesPlaybook = {
  id: 'professional_services',
  label: DIGITAL_MARKETING_INDUSTRY,
  keywords: ['website', 'web design', 'landing page', 'copywriting', 'analytics', 'marketing', 'campaign'],
  aliases: [DIGITAL_MARKETING_INDUSTRY.toLowerCase()],
  sections: ['Discovery and scope', 'Design and content', 'Implementation', 'QA and launch', 'Ongoing services'],
  alwaysItemise: [
    'discovery, requirements and deliverable definition when requested',
    'requested design, content creation or migration, and included review rounds',
    'requested pages, features, tracking and integrations',
    'agreed testing, launch and handoff tasks',
    'requested recurring services as separate line items with the billing cadence in the description',
  ],
  defaultExclusions: [
    'hosting, domains, licenses and third-party subscriptions',
    'ad spend and other pass-through charges',
    'ongoing maintenance, campaign management and support',
    'additional pages, revision rounds or integrations beyond the stated scope',
  ],
  units: [
    ['fixed-scope deliverables', 'job'],
    ['pages, template designs, review rounds or integrations priced by count', 'each'],
    ['time-based services', 'hour'],
  ],
  formulas: [
    'Use the stated number of distinct deliverables. Count a shared template separately only when the scope calls for it.',
    'For recurring work, state the quoted billing cadence and count only the periods explicitly covered.',
  ],
  mandatory: [],
  synonyms: [],
}
