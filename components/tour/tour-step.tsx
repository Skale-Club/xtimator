export interface TourStep {
  id: string
  target: string        // CSS selector — matches data-tour attribute
  title: string         // English source text → passed through t()
  description: string   // English source text → passed through t()
}

// TOUR-QA-02: copy confirmed accurate in Phase 80 browser QA (2026-05-21)
export const TOUR_STEPS: TourStep[] = [
  {
    id: 'new-project',
    target: '[data-tour="new-project"], [data-tour="projects"]',
    title: 'Start here',
    description: 'Start a project with the + button or from Projects.',
  },
  {
    id: 'projects',
    // On mobile, Projects lives inside the bottom-bar "More" menu — fall back to
    // that button when the sidebar anchor isn't visible (findVisibleTarget picks
    // the first visible match: sidebar item on desktop, More button on mobile).
    target: '[data-tour="projects"], [data-tour="more-menu"]',
    title: 'Your projects',
    description: 'All job sites in one place. Open any to view its estimate.',
  },
  {
    id: 'clients',
    target: '[data-tour="clients"]',
    title: 'Client management',
    description: 'Clients are saved automatically when you send an estimate.',
  },
  {
    id: 'price-book',
    // On mobile, Price Book lives inside the bottom-bar "More" menu — same
    // fallback-to-More-button pattern as the Projects step above.
    target: '[data-tour="price-book"], [data-tour="more-menu"]',
    title: 'Price Book',
    description: 'Save your most-used items to speed up future estimates.',
  },
  {
    id: 'language-toggle',
    target: '[data-tour="language-toggle"]',
    title: 'Send in any language',
    description: 'Switch languages | estimates can be sent in EN, PT, or ES.',
  },
]
