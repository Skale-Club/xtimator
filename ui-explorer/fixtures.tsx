import { useState, type ComponentType, type ReactNode } from 'react';
import { FolderOpen, Info, Plus } from 'lucide-react';
import ClientsLoading from '@/app/(app)/clients/loading';
import DashboardLoading from '@/app/(app)/dashboard/loading';
import ProjectsLoading from '@/app/(app)/projects/loading';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Calendar } from '@/components/ui/calendar';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ListCard } from '@/components/ui/list-page';
import { MoneyInput } from '@/components/ui/money-input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Progress } from '@/components/ui/progress';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Slider } from '@/components/ui/slider';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { ClientList } from '@/components/clients/client-list';
import { DashboardWelcome } from '@/components/dashboard/dashboard-welcome';
import { EmptyState } from '@/components/dashboard/empty-state';
import { ProjectList } from '@/components/dashboard/project-list';
import { StatCard } from '@/components/dashboard/stat-card';
import { StatCards } from '@/components/dashboard/stat-cards';
import { StatusBadge } from '@/components/dashboard/status-badge';
import { PriceBookList } from '@/components/price-book/price-book-list';
import { ProjectsPageShell } from '@/components/projects/projects-page-shell';
import { EstimateDocumentModern } from '@/components/share/estimate-document-modern';
import { EstimateDocument } from '@/components/workspace/estimate/estimate-document';
import type {
  DocumentClient,
  DocumentCompany,
  EstimateDocumentData,
} from '@/lib/estimate/document/model';
import type { ClientListItem } from '@/lib/queries/clients';
import type { ProjectWithClient } from '@/lib/queries/dashboard';
import type { PriceBookFolder, PriceBookItem } from '@/lib/queries/price-book';
import type { ProjectListRow } from '@/lib/queries/project';

function Panel({ children }: { children: ReactNode }) {
  return <main className="mx-auto grid w-full max-w-lg gap-4 p-4 sm:p-6">{children}</main>;
}

function VariantControl<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly T[];
  onChange: (value: T) => void;
}) {
  return (
    <label className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
      {label}
      <select
        className="rounded-md border bg-background px-2 py-1 text-foreground"
        value={value}
        onChange={(event) => onChange(event.target.value as T)}
      >
        {options.map((option) => (
          <option key={option} value={option}>
            {option.charAt(0).toUpperCase() + option.slice(1).replaceAll('-', ' ')}
          </option>
        ))}
      </select>
    </label>
  );
}

const buttonVariants = [
  'default',
  'primary',
  'premium',
  'secondary',
  'outline',
  'ghost',
  'link',
  'destructive',
] as const;
function ButtonFixture() {
  const [variant, setVariant] = useState<(typeof buttonVariants)[number]>('primary');
  const [disabled, setDisabled] = useState(false);
  const [clicks, setClicks] = useState(0);
  return (
    <Panel>
      <div className="flex flex-wrap gap-2">
        <Button variant={variant} disabled={disabled} onClick={() => setClicks((count) => count + 1)}>
          <Plus /> New estimate
        </Button>
        <Button variant="outline">View estimates</Button>
        <Button variant="secondary">Save draft</Button>
        <Badge variant="success">Accepted</Badge>
      </div>
      <VariantControl label="Variant" value={variant} options={buttonVariants} onChange={setVariant} />
      <label className="flex items-center gap-2 text-sm">
        <Checkbox checked={disabled} onCheckedChange={(value) => setDisabled(value === true)} /> Disabled
      </label>
      <output className="text-sm text-muted-foreground">Clicks: {clicks}</output>
    </Panel>
  );
}

const badgeVariants = [
  'default',
  'secondary',
  'outline',
  'success',
  'brand',
  'warning',
  'danger',
  'destructive',
] as const;
function BadgeFixture() {
  const [variant, setVariant] = useState<(typeof badgeVariants)[number]>('success');
  return (
    <Panel>
      <Badge variant={variant}>Estimate status</Badge>
      <VariantControl label="Variant" value={variant} options={badgeVariants} onChange={setVariant} />
    </Panel>
  );
}

function InputFixture() {
  const [invalid, setInvalid] = useState(false);
  return (
    <Panel>
      <div className="grid gap-2">
        <Label htmlFor="fixture-input">Project name</Label>
        <Input id="fixture-input" defaultValue="Porch restoration" aria-invalid={invalid} />
      </div>
      <label className="flex items-center gap-2 text-sm">
        <Checkbox checked={invalid} onCheckedChange={(value) => setInvalid(value === true)} /> Invalid
      </label>
    </Panel>
  );
}

function TextareaFixture() {
  return (
    <Panel>
      <Label htmlFor="fixture-notes">Estimate notes</Label>
      <Textarea
        id="fixture-notes"
        defaultValue="Protect the entryway and remove debris at the end of the job."
      />
    </Panel>
  );
}

function CheckboxFixture() {
  const [checked, setChecked] = useState<boolean | 'indeterminate'>('indeterminate');
  return (
    <Panel>
      <label className="flex items-center gap-2 text-sm">
        <Checkbox checked={checked} onCheckedChange={setChecked} /> Select all line items
      </label>
      <Button variant="outline" className="w-fit" onClick={() => setChecked('indeterminate')}>
        Reset to mixed
      </Button>
    </Panel>
  );
}

function SwitchFixture() {
  const [enabled, setEnabled] = useState(true);
  return (
    <Panel>
      <label className="flex items-center gap-2 text-sm">
        <Switch checked={enabled} onCheckedChange={setEnabled} /> Include warranty terms
      </label>
      <output className="text-sm text-muted-foreground">{enabled ? 'Included' : 'Hidden'}</output>
    </Panel>
  );
}

function SliderFixture() {
  const [amount, setAmount] = useState([30]);
  return (
    <Panel>
      <p className="text-sm">
        Deposit <output>{amount[0]}%</output>
      </p>
      <Slider
        aria-label="Deposit percentage"
        value={amount}
        onValueChange={setAmount}
        min={0}
        max={100}
        step={5}
      />
    </Panel>
  );
}

function SelectFixture() {
  return (
    <Panel>
      <Label htmlFor="fixture-currency">Currency</Label>
      <Select defaultValue="USD">
        <SelectTrigger id="fixture-currency">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="USD">US Dollar</SelectItem>
          <SelectItem value="CAD">Canadian Dollar</SelectItem>
          <SelectItem value="BRL">Brazilian Real</SelectItem>
        </SelectContent>
      </Select>
    </Panel>
  );
}

function TabsFixture() {
  return (
    <Panel>
      <Tabs defaultValue="estimate">
        <TabsList>
          <TabsTrigger value="estimate">Estimate</TabsTrigger>
          <TabsTrigger value="client">Client</TabsTrigger>
        </TabsList>
        <TabsContent value="estimate">Porch restoration</TabsContent>
        <TabsContent value="client">Harper Morgan</TabsContent>
      </Tabs>
    </Panel>
  );
}

function DropdownMenuFixture() {
  const [selection, setSelection] = useState('Choose an action');
  return (
    <Panel>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" className="w-fit">
            Estimate actions
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuItem onSelect={() => setSelection('View estimate')}>
            View estimate
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setSelection('Duplicate estimate')}>
            Duplicate estimate
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <output className="text-sm text-muted-foreground">{selection}</output>
    </Panel>
  );
}

function DialogFixture() {
  return (
    <Panel>
      <Dialog>
        <DialogTrigger asChild>
          <Button className="w-fit">Estimate details</Button>
        </DialogTrigger>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Porch restoration</DialogTitle>
            <DialogDescription>Estimate 0042 · Harper Morgan</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">Close</Button>
            </DialogClose>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Panel>
  );
}

function PopoverFixture() {
  return (
    <Panel>
      <Popover>
        <PopoverTrigger asChild>
          <Button variant="outline" className="w-fit">
            Payment terms
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start">
          Deposit due on approval. Balance due on completion.
        </PopoverContent>
      </Popover>
    </Panel>
  );
}

function CalendarFixture() {
  const [date, setDate] = useState<Date | undefined>(new Date(2026, 10, 18));
  return (
    <Panel>
      <Calendar mode="single" selected={date} onSelect={setDate} defaultMonth={new Date(2026, 10)} />
      <output className="text-sm text-muted-foreground">
        {date?.toLocaleDateString('en-US') ?? 'No date selected'}
      </output>
    </Panel>
  );
}

function ProgressFixture() {
  const [value, setValue] = useState([65]);
  return (
    <Panel>
      <p className="text-sm">
        Progress <output>{value[0]}%</output>
      </p>
      <Progress value={value[0]} aria-label="Progress" />
      <Slider aria-label="Change progress" value={value} onValueChange={setValue} max={100} step={5} />
    </Panel>
  );
}

function AvatarFixture() {
  return (
    <Panel>
      <div className="flex flex-wrap items-center gap-4">
        <Avatar size="sm">
          <AvatarFallback>AR</AvatarFallback>
        </Avatar>
        <Avatar>
          <AvatarFallback>HM</AvatarFallback>
        </Avatar>
        <Avatar size="lg">
          <AvatarFallback>TC</AvatarFallback>
        </Avatar>
      </div>
    </Panel>
  );
}

const alertVariants = ['default', 'destructive'] as const;
function AlertFixture() {
  const [variant, setVariant] = useState<(typeof alertVariants)[number]>('default');
  return (
    <Panel>
      <Alert variant={variant}>
        <Info />
        <AlertTitle>{variant === 'destructive' ? 'Amount missing' : 'Estimate details'}</AlertTitle>
        <AlertDescription>
          {variant === 'destructive'
            ? 'Add an amount to the line item.'
            : 'Review line items before sending.'}
        </AlertDescription>
      </Alert>
      <VariantControl label="Variant" value={variant} options={alertVariants} onChange={setVariant} />
    </Panel>
  );
}

const currencies = ['USD', 'BRL', 'JPY'] as const;
function MoneyInputFixture() {
  const [value, setValue] = useState(1625.75);
  const [currency, setCurrency] = useState<(typeof currencies)[number]>('USD');
  return (
    <Panel>
      <Label htmlFor="fixture-money">Unit price</Label>
      <MoneyInput id="fixture-money" value={value} onValueChange={setValue} currencyCode={currency} />
      <VariantControl label="Currency" value={currency} options={currencies} onChange={setCurrency} />
    </Panel>
  );
}

const cardVariants = ['default', 'glass', 'glass-strong', 'stat'] as const;
function CardFixture() {
  const [variant, setVariant] = useState<(typeof cardVariants)[number]>('default');
  return (
    <Panel>
      <Card variant={variant}>
        <CardHeader>
          <CardTitle>Porch restoration</CardTitle>
          <CardDescription>Estimate 0042</CardDescription>
        </CardHeader>
        <CardContent>
          <Badge variant="success">Accepted</Badge>
        </CardContent>
      </Card>
      <VariantControl label="Variant" value={variant} options={cardVariants} onChange={setVariant} />
    </Panel>
  );
}

function EmptyStateFixture() {
  const [clicked, setClicked] = useState(false);
  return (
    <Panel>
      <EmptyState
        icon={FolderOpen}
        title="No projects"
        description="Create a project to start an estimate."
        actionLabel="New project"
        onAction={() => setClicked(true)}
      />
      {clicked && (
        <output className="text-center text-sm text-muted-foreground">New project selected</output>
      )}
    </Panel>
  );
}

const estimateStatuses = ['unopened', 'viewed', 'accepted', 'declined'] as const;
function StatusBadgeFixture() {
  const [state, setState] = useState<(typeof estimateStatuses)[number]>('viewed');
  return (
    <Panel>
      <StatusBadge status="sent" estimate={{ state, views: 2 }} />
      <VariantControl
        label="Client response"
        value={state}
        options={estimateStatuses}
        onChange={setState}
      />
    </Panel>
  );
}

const statTones = ['blue', 'amber', 'emerald', 'violet'] as const;
function StatCardFixture() {
  const [tone, setTone] = useState<(typeof statTones)[number]>('blue');
  return (
    <Panel>
      <StatCard icon={FolderOpen} label="Active Projects" value={18} delta="+3 this month" tone={tone} />
      <VariantControl label="Tone" value={tone} options={statTones} onChange={setTone} />
    </Panel>
  );
}

const estimateDate = '2026-11-18T12:00:00Z';
const clients: ClientListItem[] = [
  {
    id: 'fixture-morgan',
    name: 'Harper Morgan',
    city: 'Somerville',
    project_count: 3,
    total_value: 11930,
  },
  {
    id: 'fixture-cooper',
    name: 'Taylor Cooper',
    city: 'Cambridge',
    project_count: 1,
    total_value: 2750,
  },
  { id: 'fixture-rivera', name: 'Avery Rivera', city: 'Belmont', project_count: 2, total_value: 6160 },
  { id: 'fixture-bell', name: 'Jordan Bell', city: 'Arlington', project_count: 0, total_value: 0 },
].map((client, index) => ({
  ...client,
  email: client.name.toLowerCase().replace(' ', '.') + '@example.com',
  phone: index === 3 ? null : `+1617555010${index}`,
  logo_url: null,
  created_at: estimateDate,
  last_activity_at: client.project_count ? estimateDate : null,
  address: null,
  state: 'MA',
  zip: null,
  notes: null,
  preferred_language: null,
}));

const projects: (ProjectWithClient & ProjectListRow)[] = [
  { name: 'Porch restoration', project_type: 'Carpentry', total: 4115, status: 'sent' },
  { name: 'Garage lighting', project_type: 'Electrical', total: 2750, status: 'estimate_ready' },
  { name: 'Guest bath repaint', project_type: 'Painting', total: 1940, status: 'draft' },
].map((project, index) => ({
  ...project,
  id: `fixture-project-${index + 1}`,
  client: { id: clients[index].id, name: clients[index].name },
  created_at: estimateDate,
  currency_code: 'USD',
  payment_status: null,
  paid_at: null,
  archived_at: null,
  deleted_at: null,
  cover_mode: 'none',
  cover_thumb_path: null,
  sort_order: index,
}));

function DashboardScenario({ empty = false }: { empty?: boolean }) {
  return (
    <main className="min-w-0 pb-8">
      <DashboardWelcome firstName="Avery" />
      <StatCards
        stats={
          empty
            ? { totalProjects: 0, pendingEstimates: 0, acceptedEstimates: 0, totalRevenue: 0 }
            : { totalProjects: 18, pendingEstimates: 6, acceptedEstimates: 8, totalRevenue: 31435 }
        }
        currencyCode="USD"
      />
      <section className="mt-8 px-4 sm:mt-12 sm:px-6">
        <ListCard>
          <ProjectList projects={empty ? [] : projects} />
        </ListCard>
      </section>
    </main>
  );
}

function ClientsScenario({ empty = false }: { empty?: boolean }) {
  return (
    <main className="w-full space-y-4 p-4 sm:p-6">
      <ClientList clients={empty ? [] : clients} companyId="fixture-company" currencyCode="USD" />
    </main>
  );
}

function ProjectsScenario({ empty = false }: { empty?: boolean }) {
  return (
    <main className="min-w-0">
      <ProjectsPageShell
        projects={empty ? [] : projects}
        clients={empty ? [] : clients}
        status="active"
        clientId={null}
        companyId="fixture-company"
        currencyCode="USD"
      />
    </main>
  );
}

const folders: PriceBookFolder[] = ['Carpentry', 'Painting'].map((name, index) => ({
  id: `fixture-folder-${index}`,
  name,
  company_id: 'fixture-company',
  sort_order: index,
  created_at: estimateDate,
}));
const priceItems: PriceBookItem[] = [
  { name: 'Install cedar treads', folder: 0, unit: 'each', unit_price: 435 },
  { name: 'Repair porch framing', folder: 0, unit: 'hour', unit_price: 95 },
  { name: 'Paint interior railing', folder: 1, unit: 'linear ft', unit_price: 24 },
  { name: 'Patch wall and prime', folder: 1, unit: 'hour', unit_price: 75 },
].map(({ folder, ...item }, index) => ({
  ...item,
  id: `fixture-service-${index}`,
  company_id: 'fixture-company',
  currency_code: 'USD',
  folder_id: folders[folder].id,
  folder_name: folders[folder].name,
  notes: null,
  created_at: estimateDate,
  image_url: null,
  image_position: null,
  pricing_type: 'fixed',
  base_price: null,
  price_per_unit: null,
  minimum_price: null,
  area_sizes: null,
}));

function PriceBookScenario() {
  return (
    <main className="w-full space-y-4 p-4 sm:p-6 md:flex md:h-[calc(100dvh-3rem)] md:flex-col md:gap-4 md:space-y-0">
      <PriceBookList items={priceItems} folders={folders} currencyCode="USD" />
    </main>
  );
}

const company: DocumentCompany = {
  name: 'North Alder Renovations',
  owner_name: 'Avery Rivera',
  phone: '+16175550199',
  email: 'office@north-alder.example',
  website: null,
  address: null,
  city: 'Somerville',
  state: 'MA',
  zip: '02143',
  logo_url: null,
  brand_primary_color: null,
};

const estimateClient: DocumentClient = {
  ...clients[0],
  address: '42 Example Avenue',
  zip: '02145',
};

const estimate: EstimateDocumentData = {
  summary: 'Restore the front porch and replace deteriorated stair treads with sealed cedar.',
  notes: 'Schedule exterior work for dry weather.',
  timeline: 'Three working days after materials arrive.',
  payment_terms: 'Deposit due on approval. Balance due on completion.',
  warranty_terms: 'One-year workmanship warranty.',
  discount_type: null,
  discount_value: 0,
  discount_amount: 0,
  tax_rate: 0,
  tax_amount: 0,
  subtotal: 4115,
  total: 4115,
  currency_code: 'USD',
  deposit_type: 'percent',
  deposit_value: 25,
  deposit: 1028.75,
  balance_due: 3086.25,
  estimate_date: '2026-11-18',
  estimate_number: '0042',
  presentation_settings: null,
  sections: [
    {
      id: 'prep',
      title: 'Preparation',
      subtotal: 950,
      items: [
        {
          id: 'remove',
          description: 'Remove damaged boards and prepare porch framing',
          quantity: 1,
          unit: 'lot',
          unit_price: 950,
          total: 950,
        },
      ],
    },
    {
      id: 'finish',
      title: 'Installation and finish',
      subtotal: 3165,
      items: [
        {
          id: 'treads',
          description: 'Install sealed cedar treads',
          quantity: 5,
          unit: 'each',
          unit_price: 435,
          total: 2175,
        },
        {
          id: 'railing',
          description: 'Sand and refinish porch railings',
          quantity: 12,
          unit: 'linear ft',
          unit_price: 82.5,
          total: 990,
        },
      ],
    },
  ],
};

const templates = ['classic', 'modern'] as const;
function SharedEstimateScenario() {
  const [template, setTemplate] = useState<(typeof templates)[number]>('classic');
  const props = {
    company,
    client: estimateClient,
    data: estimate,
    projectName: 'Porch restoration',
    projectType: 'Carpentry',
    estimateVersion: 1,
    estimateSeq: 42,
    estimateCreatedAt: estimateDate,
  };
  return (
    <main className="mx-auto grid max-w-[53rem] gap-3 p-4 sm:p-6">
      <VariantControl label="Template" value={template} options={templates} onChange={setTemplate} />
      {template === 'classic' ? (
        <EstimateDocument mode="view" {...props} />
      ) : (
        <EstimateDocumentModern {...props} />
      )}
    </main>
  );
}

export const componentFixtures: Record<string, ComponentType> = {
  Alert: AlertFixture,
  Avatar: AvatarFixture,
  Badge: BadgeFixture,
  Button: ButtonFixture,
  Calendar: CalendarFixture,
  Card: CardFixture,
  Checkbox: CheckboxFixture,
  Dialog: DialogFixture,
  DropdownMenu: DropdownMenuFixture,
  EmptyState: EmptyStateFixture,
  Input: InputFixture,
  MoneyInput: MoneyInputFixture,
  Popover: PopoverFixture,
  Progress: ProgressFixture,
  Select: SelectFixture,
  Slider: SliderFixture,
  StatCard: StatCardFixture,
  StatusBadge: StatusBadgeFixture,
  Switch: SwitchFixture,
  Tabs: TabsFixture,
  Textarea: TextareaFixture,
};

export const screenFixtures: Record<string, ComponentType> = {
  dashboard: () => <DashboardScenario />,
  'dashboard-empty': () => <DashboardScenario empty />,
  'dashboard-loading': DashboardLoading,
  clients: () => <ClientsScenario />,
  'clients-empty': () => <ClientsScenario empty />,
  'clients-loading': ClientsLoading,
  projects: () => <ProjectsScenario />,
  'projects-empty': () => <ProjectsScenario empty />,
  'projects-loading': ProjectsLoading,
  'price-book': PriceBookScenario,
  'shared-estimate': SharedEstimateScenario,
};
