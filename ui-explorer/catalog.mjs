export const tokenFile = 'app/globals.css';

export const scenarios = [
  { id: 'dashboard', name: 'Dashboard', group: 'Workspace', file: 'app/(app)/dashboard/page.tsx' },
  {
    id: 'dashboard-empty',
    name: 'Dashboard — empty',
    group: 'Workspace',
    file: 'app/(app)/dashboard/page.tsx',
  },
  {
    id: 'dashboard-loading',
    name: 'Dashboard — loading',
    group: 'Workspace',
    file: 'app/(app)/dashboard/loading.tsx',
  },
  { id: 'clients', name: 'Clients', group: 'Workspace', file: 'app/(app)/clients/page.tsx' },
  {
    id: 'clients-empty',
    name: 'Clients — empty',
    group: 'Workspace',
    file: 'app/(app)/clients/page.tsx',
  },
  {
    id: 'clients-loading',
    name: 'Clients — loading',
    group: 'Workspace',
    file: 'app/(app)/clients/loading.tsx',
  },
  { id: 'projects', name: 'Projects', group: 'Workspace', file: 'app/(app)/projects/page.tsx' },
  {
    id: 'projects-empty',
    name: 'Projects — empty',
    group: 'Workspace',
    file: 'app/(app)/projects/page.tsx',
  },
  {
    id: 'projects-loading',
    name: 'Projects — loading',
    group: 'Workspace',
    file: 'app/(app)/projects/loading.tsx',
  },
  { id: 'price-book', name: 'Price Book', group: 'Workspace', file: 'app/(app)/price-book/page.tsx' },
  {
    id: 'shared-estimate',
    name: 'Shared estimate',
    group: 'Public estimate',
    file: 'app/estimate/[token]/[estimateSlug]/page.tsx',
  },
].map((scenario) => ({ ...scenario, kind: 'screen', fixture: true, scenario: scenario.id }));

export const componentFixtures = new Map([
  ['components/ui/alert.tsx', 'Alert'],
  ['components/ui/avatar.tsx', 'Avatar'],
  ['components/ui/badge.tsx', 'Badge'],
  ['components/ui/button.tsx', 'Button'],
  ['components/ui/calendar.tsx', 'Calendar'],
  ['components/ui/card.tsx', 'Card'],
  ['components/ui/checkbox.tsx', 'Checkbox'],
  ['components/ui/dialog.tsx', 'Dialog'],
  ['components/ui/dropdown-menu.tsx', 'DropdownMenu'],
  ['components/ui/input.tsx', 'Input'],
  ['components/ui/money-input.tsx', 'MoneyInput'],
  ['components/ui/popover.tsx', 'Popover'],
  ['components/ui/progress.tsx', 'Progress'],
  ['components/ui/select.tsx', 'Select'],
  ['components/ui/slider.tsx', 'Slider'],
  ['components/ui/switch.tsx', 'Switch'],
  ['components/ui/tabs.tsx', 'Tabs'],
  ['components/ui/textarea.tsx', 'Textarea'],
  ['components/dashboard/empty-state.tsx', 'EmptyState'],
  ['components/dashboard/stat-card.tsx', 'StatCard'],
  ['components/dashboard/status-badge.tsx', 'StatusBadge'],
]);
