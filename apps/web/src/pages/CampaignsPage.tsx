import { useState, useEffect } from 'react';
import { Card, CardBody, CardHeader, Chip, Button, ModalContent, ModalHeader, ModalBody, ModalFooter, Input, Select, SelectItem, Textarea, useDisclosure, addToast, Drawer, DrawerContent, DrawerHeader, DrawerBody, Spinner, Tab, Tabs, Tooltip as HTooltip } from '@heroui/react';
import { Modal } from '../components/AppModal';
import { Link, useSearchParams } from 'react-router-dom';
import { FiBarChart2, FiPlus, FiEdit2, FiTrash2, FiChevronRight, FiUser, FiCalendar, FiTarget, FiDollarSign } from 'react-icons/fi';
import {
  useCampaigns, useCampaignPerformance,
  useCreateCampaign, useUpdateCampaign, useDeleteCampaign, useRecordCampaignSpend, useProjects,
  useCampaign, useCampaignLeads, useCustomOptions,
} from '../hooks/useApi';
import { LoadingState, ErrorState, EmptyState } from '../components/ui';
import { useAuthStore } from '../store/authStore';
import { fmt, errMsg, fmtDate, localToday } from '../utils/fmt';
import CampaignOverview from '../components/campaigns/CampaignOverview';
import CampaignCharts from '../components/campaigns/CampaignCharts';
import CampaignDailyTab from '../components/campaigns/CampaignDailyTab';
import CampaignSplitTab from '../components/campaigns/CampaignSplitTab';
import CampaignMonthsTab from '../components/campaigns/CampaignMonthsTab';
import LeadQualityBar from '../components/campaigns/LeadQualityBar';
import { AddLeadsToCampaignModal } from '../components/campaigns/AddLeadsToCampaignModal';
import { PACE_COLOR, PACE_LABEL } from '../hooks/useCampaignDays';
import { CHANNELS, CHANNEL_FILL, OTHER_NAME_MAX, channelLabel } from '../utils/channels';

const STATUSES = ['PLANNED', 'ACTIVE', 'PAUSED', 'COMPLETED'];


const STATUS_COLOR: Record<string, 'default' | 'primary' | 'success' | 'warning' | 'danger'> = {
  PLANNED: 'default',
  ACTIVE: 'success',
  PAUSED: 'warning',
  COMPLETED: 'primary',
};

/** 2.4× — the same return format as the Overview tiles. */
const times = (n: number) => `${n >= 10 ? n.toFixed(0) : n.toFixed(1)}×`;

export default function CampaignsPage() {
  const { hasPermission } = useAuthStore();
  const canCreate = hasPermission('campaign:create');
  const canSpend = hasPermission('campaign:spend');
  const canEdit = hasPermission('campaign:edit');
  const canDelete = hasPermission('campaign:delete');

  const { data: projects } = useProjects();
  // No project filter — always combined across every project (portfolio + project-specific).
  const { data: performance, isLoading: perfLoading } = useCampaignPerformance();
  const { data: campaigns } = useCampaigns();
  // Overview (each role's headline numbers) or Campaigns (the list, charts and spend).
  const [searchParams, setSearchParams] = useSearchParams();
  const tab = searchParams.get('tab') === 'campaigns' ? 'campaigns' : 'overview';
  const setTab = (t: string) => {
    const p = new URLSearchParams(searchParams);
    if (t === 'campaigns') p.set('tab', 'campaigns'); else p.delete('tab');
    setSearchParams(p, { replace: true });
  };

  const formModal = useDisclosure();
  const spendModal = useDisclosure();
  const deleteModal = useDisclosure();
  const [spendTarget, setSpendTarget] = useState<any>(null);
  const [editTarget, setEditTarget] = useState<any>(null);
  const [deleteTarget, setDeleteTarget] = useState<any>(null);
  // The campaign whose leads are open in the side panel (a performance row).
  const [openRow, setOpenRow] = useState<any>(null);
  const deleteCampaign = useDeleteCampaign();

  if (perfLoading) return <LoadingState />;

  const perf = (performance as any[]) || [];

  // KPI rollup across the full performance table.
  const totalSpend = perf.reduce((s, c) => s + c.totalSpend, 0);
  const totalLeads = perf.reduce((s, c) => s + c.leadCount, 0);
  const totalConverted = perf.reduce((s, c) => s + c.convertedCount, 0);
  const totalRevenue = perf.reduce((s, c) => s + c.convertedRevenue, 0);
  const overallRoi = totalSpend > 0 ? totalRevenue / totalSpend : null;
  const activeCount = ((campaigns as any[]) || []).filter((c: any) => c.status === 'ACTIVE').length;

  // Full campaign records (with linked projects, dates, notes, etc.) keyed by id —
  // the performance rows only carry aggregate/report fields, not the raw editable ones.
  const campaignsById = new Map(((campaigns as any[]) || []).map((c: any) => [c.id, c]));

  const openCreate = () => { setEditTarget(null); formModal.onOpen(); };
  const openEdit = (c: any) => { setEditTarget(campaignsById.get(c.campaignId) ?? null); formModal.onOpen(); };
  const openDelete = (c: any) => { setDeleteTarget(c); deleteModal.onOpen(); };
  // The overview names a campaign by id; the side panel reads its performance row.
  const openCampaign = (campaignId: string) => {
    const row = perf.find((c) => c.campaignId === campaignId);
    if (row) setOpenRow(row);
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    try {
      await deleteCampaign.mutateAsync(deleteTarget.campaignId);
      addToast({ title: 'Campaign deleted', color: 'success' });
      deleteModal.onClose();
      setDeleteTarget(null);
    } catch (err) {
      addToast({ title: errMsg(err, 'Failed to delete campaign'), color: 'danger' });
    }
  };

  return (
    <div className="p-6 space-y-4 max-w-7xl mx-auto">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-gray-800 flex items-center gap-2">
            <FiBarChart2 className="text-blue-600" /> Ads & Campaigns
          </h1>
          <p className="text-sm text-gray-500 mt-1">Marketing spend, lead attribution, and ROI by campaign — combined across every project.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {/* One primary action (design audit, 9 Dec 2026): entering the day's numbers is the
              agency's daily job; a new campaign is occasional, so it is the quieter button. */}
          <Button as={Link} to="/campaigns/daily" size="sm" variant={canSpend ? 'solid' : 'flat'} color={canSpend ? 'primary' : 'default'} startContent={<FiCalendar />}>
            {canSpend ? 'Daily update' : 'Daily numbers'}
          </Button>
          <Button as={Link} to="/campaigns/budgets" size="sm" variant="bordered" startContent={<FiTarget />}>
            Budgets
          </Button>
          {canCreate && (
            <Button size="sm" variant="bordered" startContent={<FiPlus />} onPress={openCreate}>
              New Campaign
            </Button>
          )}
        </div>
      </div>

      <Tabs aria-label="Ads & Campaigns" selectedKey={tab} onSelectionChange={(k) => setTab(String(k))} variant="underlined">
        <Tab key="overview" title="Overview" />
        <Tab key="campaigns" title="Campaigns" />
      </Tabs>

      {tab === 'overview' ? (
        <CampaignOverview onOpenCampaign={openCampaign} />
      ) : (
      <>
      {/* All-time summary, drawn like the Overview tiles so the two tabs read as one page. It
          used to say "conversions" for what are deals, and gave no hint it was all-time next to
          a "This month" overview (design audit, 9 Dec 2026). */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-px bg-gray-200 border border-gray-200 rounded-xl overflow-hidden">
        {[
          { label: 'Active campaigns', value: activeCount.toString(), sub: 'Running now' },
          { label: 'Spend', value: fmt(totalSpend), sub: 'All time' },
          { label: 'Leads / deals', value: `${totalLeads} / ${totalConverted}`, sub: 'All time' },
          { label: 'Return on spend', value: overallRoi != null ? times(overallRoi) : '—', sub: 'All time' },
        ].map((t) => (
          <div key={t.label} className="bg-white px-4 py-3">
            <span className="block text-xs text-gray-500">{t.label}</span>
            <span className="block text-2xl font-semibold text-gray-900 tabular-nums mt-1 whitespace-nowrap">{t.value}</span>
            <span className="block text-xs text-gray-500 mt-1">{t.sub}</span>
          </div>
        ))}
      </div>

      {/* Performance table */}
      <Card shadow="sm">
        {/* The hint wraps under the title on a phone; beside it, it squeezed the title onto
            two lines (second audit, 9 Dec 2026). */}
        <CardHeader className="pb-2 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <p className="font-semibold text-sm text-gray-700 whitespace-nowrap">Campaign performance</p>
          <p className="text-xs text-gray-500">Click a campaign to see every lead it brought in</p>
        </CardHeader>
        <CardBody className="pt-0 responsive-table-wrap">
          {perf.length === 0 ? (
            <EmptyState
              title="No campaigns yet"
              message="Create a campaign to start tracking ad spend and lead attribution."
              action={canCreate ? <Button size="sm" color="primary" startContent={<FiPlus />} onPress={openCreate}>New Campaign</Button> : null}
            />
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="text-xs text-gray-500 border-b border-gray-100">
                  <th className="text-left py-2 pr-3">Campaign</th>
                  <th className="text-left py-2 pr-3">Channel</th>
                  <th className="text-left py-2 pr-3">Status</th>
                  <th className="text-right py-2 pr-3">Spend</th>
                  <th className="text-left py-2 pr-3">This month</th>
                  <th className="text-right py-2 pr-3">Leads</th>
                  <th className="text-right py-2 pr-3">Deals</th>
                  <th className="text-right py-2 pr-3">CPL</th>
                  <th className="text-right py-2 pr-3">CPA</th>
                  <th className="text-right py-2 pr-3">ROI</th>
                  <th className="text-right py-2 pr-3">
                    <HTooltip size="sm" content="Open deals (LOI, under contract, draft leases) per dollar spent">
                      <span className="underline decoration-dotted underline-offset-2 cursor-help">Pipeline</span>
                    </HTooltip>
                  </th>
                  <th className="text-right py-2"></th>
                </tr>
              </thead>
              <tbody>
                {perf.map((c) => (
                  <tr
                    key={c.campaignId}
                    className="border-b border-gray-50 hover:bg-gray-50 cursor-pointer"
                    onClick={() => setOpenRow(c)}
                  >
                    <td className="py-2 pr-3 font-medium text-gray-800 min-w-[10rem]">
                      {/* A real button so the panel opens from the keyboard too; the row
                          click is a convenience for the mouse. */}
                      <button
                        type="button"
                        className="text-left hover:text-blue-700 hover:underline focus-visible:outline-2 focus-visible:outline-blue-500 rounded"
                        onClick={(e) => { e.stopPropagation(); setOpenRow(c); }}
                      >
                        {c.name}
                      </button>
                      {/* Projects under the name: a column of chips pushed the table past a
                          laptop's width once budget and pipeline joined it (phase 2). */}
                      <span className="block text-[11px] font-normal text-gray-500 mt-0.5">
                        {(c.projects as any[])?.length > 0 ? c.projects.map((p: any) => p.name).join(', ') : 'All projects'}
                      </span>
                      {campaignsById.get(c.campaignId)?.missingYesterday && (
                        <Chip size="sm" variant="flat" color="warning" className="text-[11px] mt-1 flex">No update for yesterday</Chip>
                      )}
                    </td>
                    <td className="py-2 pr-3">
                      {/* The channel colour tints the ground and fills the dot; the LABEL
                          is neutral. CHANNEL_FILL is a chart palette, picked to read as
                          areas on white, and using the same hex for text on a 12.5% tint
                          of itself measured 2.25:1 for Google Ads. Same rule as the
                          Recharts legends: the swatch carries the colour, the word does not. */}
                      <Chip size="sm" variant="flat" className="text-[11px] text-gray-800"
                        style={{ backgroundColor: (CHANNEL_FILL[c.channel] || '#94a3b8') + '20' }}
                        startContent={
                          <span
                            className="ml-1 h-2 w-2 shrink-0 rounded-full"
                            style={{ backgroundColor: CHANNEL_FILL[c.channel] || '#94a3b8' }}
                            aria-hidden
                          />
                        }>
                        {channelLabel(c.channel, c.channelOther, true)}
                      </Chip>
                    </td>
                    <td className="py-2 pr-3">
                      <Chip size="sm" color={STATUS_COLOR[c.status] || 'default'} variant="flat" className="text-[11px]">
                        {c.status}
                      </Chip>
                    </td>
                    <td className="py-2 pr-3 text-right tabular-nums">{fmt(c.totalSpend)}</td>
                    <td className="py-2 pr-3 whitespace-nowrap">
                      {c.budget?.monthly ? (
                        <div className="flex flex-col items-start gap-0.5">
                          <Chip size="sm" variant="flat" color={PACE_COLOR[c.budget.monthly.status as keyof typeof PACE_COLOR]} className="text-[11px]">
                            {PACE_LABEL[c.budget.monthly.status as keyof typeof PACE_LABEL]}
                          </Chip>
                          <span className="text-[11px] text-gray-600 tabular-nums">{fmt(c.budget.monthly.spent)} of {fmt(c.budget.monthly.amount)}</span>
                        </div>
                      ) : <span className="text-gray-500">—</span>}
                    </td>
                    <td className="py-2 pr-3 text-right tabular-nums">
                      {c.leadCount}
                      {c.assistedCount > 0 && <span className="block text-[11px] text-gray-500">+{c.assistedCount} assisted</span>}
                    </td>
                    <td className="py-2 pr-3 text-right tabular-nums">{c.convertedCount}</td>
                    <td className="py-2 pr-3 text-right tabular-nums text-gray-600">{c.cpl != null ? fmt(c.cpl) : '—'}</td>
                    <td className="py-2 pr-3 text-right tabular-nums text-gray-600">{c.cpa != null ? fmt(c.cpa) : '—'}</td>
                    <td className="py-2 pr-3 text-right tabular-nums font-medium">
                      {c.roi != null ? (
                        <span className={c.roi >= 1 ? 'text-emerald-700' : 'text-rose-700'}>
                          {times(c.roi)}
                        </span>
                      ) : '—'}
                    </td>
                    <td className="py-2 pr-3 text-right tabular-nums text-gray-700">
                      {c.pipelineRoi != null ? (
                        <>
                          {times(c.pipelineRoi)}
                          <span className="block text-[11px] text-gray-500">{fmt(c.pipelineValue)}</span>
                        </>
                      ) : '—'}
                    </td>
                    <td className="py-2 text-right" onClick={(e) => e.stopPropagation()}>
                      <div className="flex items-center justify-end gap-1">
                        {canSpend && (
                          <HTooltip size="sm" content="Log a one-off spend">
                            <Button size="sm" variant="light" isIconOnly aria-label={`Log a one-off spend for ${c.name}`} onPress={() => { setSpendTarget(c); spendModal.onOpen(); }}>
                              <FiDollarSign className="text-xs text-gray-500" />
                            </Button>
                          </HTooltip>
                        )}
                        {canEdit && (
                          <Button size="sm" variant="light" isIconOnly onPress={() => openEdit(c)} aria-label="Edit campaign">
                            <FiEdit2 className="text-xs text-gray-400" />
                          </Button>
                        )}
                        {canDelete && (
                          <Button size="sm" variant="light" color="danger" isIconOnly onPress={() => openDelete(c)} aria-label="Delete campaign">
                            <FiTrash2 className="text-xs" />
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </CardBody>
      </Card>

      <CampaignCharts />
      </>
      )}

      {/* The latest performance row, so marking a lead or saving a split refreshes the panel's
          figures; the row from the click is only a fallback while the table reloads. */}
      <CampaignLeadsDrawer
        row={openRow ? perf.find((c) => c.campaignId === openRow.campaignId) ?? openRow : null}
        onClose={() => setOpenRow(null)}
      />
      <CampaignFormModal isOpen={formModal.isOpen} onClose={() => { formModal.onClose(); setEditTarget(null); }} projects={(projects as any[]) || []} campaign={editTarget} />
      {spendTarget && (
        <RecordSpendModal isOpen={spendModal.isOpen} onClose={() => { spendModal.onClose(); setSpendTarget(null); }} campaign={spendTarget} />
      )}
      <Modal isOpen={deleteModal.isOpen} onClose={deleteModal.onClose} size="sm">
        <ModalContent>
          <ModalHeader>Delete campaign?</ModalHeader>
          <ModalBody>
            <p className="text-sm text-gray-600">
              Delete <span className="font-medium text-gray-800">{deleteTarget?.name}</span>? It will be removed from
              lists and dashboards; historical spend and lead attribution are preserved.
            </p>
          </ModalBody>
          <ModalFooter>
            <Button size="sm" variant="light" onPress={deleteModal.onClose}>Cancel</Button>
            <Button size="sm" color="danger" onPress={handleDelete} isLoading={deleteCampaign.isPending}>Delete</Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </div>
  );
}

// ---- New / Edit Campaign modal ----

/** " · 3 monthly fees added · 2 fee months removed" after a save, or ''. */
function feeNote(fees?: { added: number; removed: number }) {
  if (!fees) return '';
  const parts: string[] = [];
  if (fees.added) parts.push(`${fees.added} monthly fee${fees.added === 1 ? '' : 's'} added`);
  if (fees.removed) parts.push(`${fees.removed} fee month${fees.removed === 1 ? '' : 's'} removed`);
  return parts.length ? ` · ${parts.join(' · ')}` : '';
}

const EMPTY_CAMPAIGN_FORM = {
  name: '', channel: 'META', channelOther: '', projectIds: [] as string[], lifetimeCap: '', status: 'ACTIVE', startDate: '', endDate: '',
  externalId: '', notes: '', cadence: 'DAILY', monthlyFee: '', monthlyFeeFrom: '',
};

function CampaignFormModal({ isOpen, onClose, projects, campaign }: { isOpen: boolean; onClose: () => void; projects: any[]; campaign?: any }) {
  const create = useCreateCampaign();
  const update = useUpdateCampaign();
  const isEdit = !!campaign;
  const [form, setForm] = useState(EMPTY_CAMPAIGN_FORM);
  const set = (k: string, v: string) => setForm((f) => ({ ...f, [k]: v }));
  const setProjectIds = (ids: string[]) => setForm((f) => ({ ...f, projectIds: ids }));

  // Re-seed the form whenever the modal opens, from the campaign being edited
  // (or blank for create). projectIds is seeded from the campaign's current links so
  // the multi-select opens pre-ticked and an unchanged save is a no-op.
  useEffect(() => {
    if (!isOpen) return;
    setForm(campaign ? {
      name: campaign.name ?? '',
      channel: campaign.channel ?? 'META',
      channelOther: campaign.channelOther ?? '',
      projectIds: ((campaign.projects as any[]) || []).map((cp) => cp.project?.id ?? cp.projectId).filter(Boolean),
      lifetimeCap: campaign.lifetimeCap != null ? String(campaign.lifetimeCap) : '',
      status: campaign.status ?? 'ACTIVE',
      startDate: campaign.startDate ? String(campaign.startDate).slice(0, 10) : '',
      endDate: campaign.endDate ? String(campaign.endDate).slice(0, 10) : '',
      externalId: campaign.externalId ?? '',
      notes: campaign.notes ?? '',
      cadence: campaign.cadence ?? 'DAILY',
      monthlyFee: campaign.monthlyFee != null ? String(campaign.monthlyFee) : '',
      monthlyFeeFrom: campaign.monthlyFeeFrom ? String(campaign.monthlyFeeFrom).slice(0, 10) : '',
    } : EMPTY_CAMPAIGN_FORM);
  }, [isOpen, campaign]);

  const submit = async () => {
    if (!form.name.trim() || !form.channel) {
      addToast({ title: 'Name and channel are required', color: 'warning' });
      return;
    }
    if (form.channel === 'OTHER' && !form.channelOther.trim()) {
      addToast({ title: 'Type the channel’s name', color: 'warning' });
      return;
    }
    if (form.startDate && form.endDate && new Date(form.startDate) > new Date(form.endDate)) {
      addToast({ title: 'End date must be after start date', color: 'warning' });
      return;
    }
    const monthly = form.cadence === 'MONTHLY';
    if (monthly && !(parseFloat(form.monthlyFee) > 0)) {
      addToast({ title: 'Enter the monthly fee', color: 'warning' });
      return;
    }
    const shared = {
      name: form.name.trim(),
      channel: form.channel,
      channelOther: form.channel === 'OTHER' ? form.channelOther.trim() : null,
      // null clears the cap on edit; on create, leave it out.
      lifetimeCap: form.lifetimeCap ? parseFloat(form.lifetimeCap) : (isEdit ? null : undefined),
      cadence: form.cadence,
      monthlyFee: monthly ? parseFloat(form.monthlyFee) : (isEdit ? null : undefined),
      monthlyFeeFrom: monthly && form.monthlyFeeFrom ? form.monthlyFeeFrom : (isEdit ? null : undefined),
      status: form.status,
      startDate: form.startDate || undefined,
      endDate: form.endDate || undefined,
      externalId: form.externalId || undefined,
      notes: form.notes || undefined,
    };
    try {
      if (isEdit) {
        // projectIds always sent on edit: the service treats it as a full replacement,
        // and an empty array is a meaningful value here (back to portfolio-wide).
        const res = await update.mutateAsync({ id: campaign.id, data: { ...shared, projectIds: form.projectIds } });
        addToast({ title: `Campaign updated${feeNote(res?.fees)}`, color: 'success' });
      } else {
        const res = await create.mutateAsync({ ...shared, projectIds: form.projectIds });
        addToast({ title: `Campaign created${feeNote(res?.fees)}`, color: 'success' });
      }
      onClose();
    } catch (err) {
      addToast({ title: errMsg(err, isEdit ? 'Failed to update campaign' : 'Failed to create campaign'), color: 'danger' });
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} size="lg" scrollBehavior="inside">
      <ModalContent>
        <ModalHeader>{isEdit ? 'Edit Campaign' : 'New Campaign'}</ModalHeader>
        <ModalBody>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input size="sm" label="Name *" value={form.name} onChange={(e) => set('name', e.target.value)} className="sm:col-span-2" />
            {/* Editable on create AND edit — UpdateCampaignDto now takes projectIds and
                the service replaces the link set. Clearing the selection makes the
                campaign portfolio-wide again. */}
            {/* Full row with a short placeholder: at half width "Portfolio-wide (leave empty
                for all)" wrapped onto the "Projects" label (UI audit, 8 Dec 2026). */}
            <Select
              size="sm"
              label="Projects"
              placeholder="All projects"
              className="sm:col-span-2"
              selectionMode="multiple"
              selectedKeys={new Set(form.projectIds)}
              onSelectionChange={(keys) => setProjectIds(Array.from(keys as Set<string>))}
              description={form.projectIds.length === 0 ? 'Portfolio-wide — counts toward every project' : undefined}
            >
              {projects.map((p) => <SelectItem key={p.id} textValue={p.name}>{p.name}</SelectItem>)}
            </Select>
            {/* Where the ads run. The same list as a lead's source, so a lead tagged with
                this campaign came from this channel without anyone picking it twice. */}
            <Select size="sm" label="Channel *" selectedKeys={new Set([form.channel])}
              onSelectionChange={(k) => { const v = Array.from(k)[0] as string | undefined; if (v) set('channel', v); }}
              description="Leads from this campaign get it as their source."
              renderValue={(items) => items.map((i) => channelLabel(String(i.key), null, true)).join(', ')}>
              {CHANNELS.map((c) => <SelectItem key={c} textValue={channelLabel(c)}>{channelLabel(c)}</SelectItem>)}
            </Select>
            {form.channel === 'OTHER' && (
              <Input size="sm" label="Channel name *" placeholder="e.g. Radio, billboard on I-35" autoFocus
                value={form.channelOther} maxLength={OTHER_NAME_MAX}
                onChange={(e) => set('channelOther', e.target.value)} />
            )}
            <Select size="sm" label="Status" selectedKeys={new Set([form.status])} onSelectionChange={(k) => set('status', Array.from(k)[0] as string)}>
              {STATUSES.map((s) => <SelectItem key={s}>{s}</SelectItem>)}
            </Select>
            <Input size="sm" label="Start date" type="date" value={form.startDate} onChange={(e) => set('startDate', e.target.value)} />
            <Input size="sm" label="End date" type="date" value={form.endDate} onChange={(e) => set('endDate', e.target.value)} />
            <Select
              size="sm"
              label="How it is paid"
              className="sm:col-span-2"
              selectedKeys={new Set([form.cadence])}
              onSelectionChange={(k) => set('cadence', (Array.from(k)[0] as string) ?? 'DAILY')}
              description={form.cadence === 'MONTHLY'
                ? 'The fee is added to spend on the 1st of each month until the end date. No daily numbers are asked for.'
                : 'Spend is entered each day in the daily update.'}
            >
              <SelectItem key="DAILY">Daily ad spend (Meta, Google)</SelectItem>
              <SelectItem key="MONTHLY">Fixed monthly fee (listing, event, broker)</SelectItem>
            </Select>
            {form.cadence === 'MONTHLY' && (
              <>
                <Input size="sm" label="Monthly fee *" type="number" min={0} startContent={<span className="text-gray-500 text-sm">$</span>} value={form.monthlyFee} onChange={(e) => set('monthlyFee', e.target.value)} />
                <Input size="sm" label="Fee starts" type="date" value={form.monthlyFeeFrom} onChange={(e) => set('monthlyFeeFrom', e.target.value)} description={isEdit && !(Number(campaign?.monthlyFee) > 0) ? 'Leave empty to start this month' : 'Leave empty to start with the start date'} />
              </>
            )}
            <Input
              size="sm"
              label="Lifetime cap"
              type="number"
              min={0}
              startContent={<span className="text-gray-500 text-sm">$</span>}
              value={form.lifetimeCap}
              onChange={(e) => set('lifetimeCap', e.target.value)}
              description="Alerts at 80% and 100%. Monthly budgets are on the Budgets page."
            />
            <Input size="sm" label="External ID" placeholder="Meta ad set / Google ID" value={form.externalId} onChange={(e) => set('externalId', e.target.value)} description="Matches rows when importing a CSV" />
            <Textarea size="sm" label="Notes" value={form.notes} onChange={(e) => set('notes', e.target.value)} minRows={2} className="sm:col-span-2" />
          </div>
        </ModalBody>
        <ModalFooter>
          <Button size="sm" variant="light" onPress={onClose}>Cancel</Button>
          <Button size="sm" color="primary" onPress={submit} isLoading={create.isPending || update.isPending}>{isEdit ? 'Save Changes' : 'Create'}</Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

// ---- Record spend modal ----

function RecordSpendModal({ isOpen, onClose, campaign }: { isOpen: boolean; onClose: () => void; campaign: any }) {
  const record = useRecordCampaignSpend();
  const [form, setForm] = useState({ amount: '', spentOn: localToday(), source: 'MANUAL', externalRef: '' });
  const set = (k: string, v: string) => setForm((f) => ({ ...f, [k]: v }));

  const submit = async () => {
    if (!form.amount || !form.spentOn) {
      addToast({ title: 'Amount and date are required', color: 'warning' });
      return;
    }
    try {
      await record.mutateAsync({
        campaignId: campaign.campaignId,
        data: {
          amount: parseFloat(form.amount),
          spentOn: form.spentOn,
          source: form.source,
          externalRef: form.externalRef || undefined,
        },
      });
      addToast({ title: 'Spend recorded', color: 'success' });
      onClose();
      setForm({ amount: '', spentOn: localToday(), source: 'MANUAL', externalRef: '' });
    } catch (err: any) {
      addToast({ title: errMsg(err, 'Failed to record spend'), color: 'danger' });
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} size="sm">
      <ModalContent>
        <ModalHeader>Log spend · {campaign.name}</ModalHeader>
        <ModalBody>
          <div className="space-y-3">
            <Input size="sm" label="Amount *" type="number" min={0} value={form.amount} onChange={(e) => set('amount', e.target.value)} />
            <Input size="sm" label="Date *" type="date" value={form.spentOn} onChange={(e) => set('spentOn', e.target.value)} />
            <Select size="sm" label="Source" selectedKeys={new Set([form.source])} onSelectionChange={(k) => set('source', Array.from(k)[0] as string)}>
              <SelectItem key="MANUAL">Manual entry</SelectItem>
              <SelectItem key="AGENCY_REPORT">Agency report</SelectItem>
              <SelectItem key="META_API">Meta API import</SelectItem>
              <SelectItem key="GOOGLE_API">Google Ads import</SelectItem>
            </Select>
            <Input size="sm" label="External ref" placeholder="Invoice ID / line item" value={form.externalRef} onChange={(e) => set('externalRef', e.target.value)} />
          </div>
        </ModalBody>
        <ModalFooter>
          <Button size="sm" variant="light" onPress={onClose}>Cancel</Button>
          <Button size="sm" color="primary" onPress={submit} isLoading={record.isPending}>Save</Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

const SALE_STATUS_LABEL: Record<string, string> = {
  PROSPECT: 'Prospect', LOI_SIGNED: 'LOI signed', UNDER_CONTRACT: 'Under contract', CLOSED: 'Closed', CANCELLED: 'Cancelled',
};

/**
 * Everyone a campaign brought in. Opened from a row of the performance table, which only
 * carries counts — the client's complaint was that there was no way to see the people
 * behind them (8 Dec 2026).
 *
 * Lead rows come from GET /campaigns/:id/leads, scoped to the viewer's projects; the count
 * held back is shown rather than silently giving a short list.
 */
function CampaignLeadsDrawer({ row, onClose }: { row: any | null; onClose: () => void }) {
  const id: string | undefined = row?.campaignId;
  const canJudge = useAuthStore((s) => s.hasPermission)('lead:edit');
  const monthlyCadence = row?.cadence === 'MONTHLY';
  const [panelTab, setPanelTab] = useState('leads');
  const [addingLeads, setAddingLeads] = useState(false);
  useEffect(() => { setPanelTab('leads'); setAddingLeads(false); }, [id]);
  const leadsQ = useCampaignLeads(id);
  const detailQ = useCampaign(id ?? '');
  const { data: statusOpts = [] } = useCustomOptions('lead_status');
  const statusLabel = (v: string) => statusOpts.find((o: any) => o.value === v)?.label ?? v.replace(/_/g, ' ');

  const leads: any[] = leadsQ.data?.leads ?? [];
  const hidden = leadsQ.data?.hiddenCount ?? 0;
  const spend: any[] = (detailQ.data as any)?.spend ?? [];
  // Sales and leases credited to this campaign (phase 2). Each deal names ONE campaign,
  // so it appears in exactly one drawer even when its lead carried several tags.
  const deals: any[] = leadsQ.data?.deals ?? [];
  const hiddenDeals = leadsQ.data?.hiddenDealCount ?? 0;

  return (
    <>
    {id && (
      <AddLeadsToCampaignModal
        isOpen={addingLeads}
        onClose={() => setAddingLeads(false)}
        campaign={{ id, name: row?.name ?? 'this campaign', channel: row?.channel, channelOther: row?.channelOther }}
      />
    )}
    <Drawer isOpen={!!row} onClose={onClose} placement="right" size="xl" scrollBehavior="inside">
      <DrawerContent>
        {() => (
          <>
            <DrawerHeader className="flex flex-col gap-2 border-b border-gray-100">
              <span className="text-lg font-semibold text-gray-900 pr-8">{row?.name}</span>
              <div className="flex flex-wrap items-center gap-1.5">
                <Chip size="sm" variant="flat" className="text-[11px]">{channelLabel(row?.channel, row?.channelOther, true)}</Chip>
                <Chip size="sm" variant="flat" color={STATUS_COLOR[row?.status] || 'default'} className="text-[11px]">{row?.status}</Chip>
                {(row?.projects as any[])?.length
                  ? row.projects.map((p: any) => <Chip key={p.id} size="sm" variant="flat" color="secondary" className="text-[11px]">{p.name}</Chip>)
                  : <Chip size="sm" variant="flat" className="text-[11px]">All Projects</Chip>}
              </div>
            </DrawerHeader>
            <DrawerBody className="py-4 space-y-5">
              <Tabs aria-label="Campaign panel" variant="underlined" size="sm" selectedKey={panelTab} onSelectionChange={(k) => setPanelTab(String(k))}>
                <Tab key="leads" title="Leads & deals" />
                {monthlyCadence ? <Tab key="months" title="Monthly" /> : <Tab key="daily" title="Daily" />}
                <Tab key="budget" title="Budget & split" />
              </Tabs>
              {panelTab === 'daily' && id ? <CampaignDailyTab campaignId={id} />
                : panelTab === 'months' && id ? <CampaignMonthsTab campaignId={id} />
                : panelTab === 'budget' && id ? <CampaignSplitTab campaignId={id} budget={row?.budget} />
                : (
              <>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                <Stat label="Spend" value={fmt(row?.totalSpend ?? 0)} />
                <Stat
                  label="Leads"
                  value={String(row?.leadCount ?? 0)}
                  sub={[
                    row?.assistedCount ? `+${row.assistedCount} assisted` : null,
                    row?.junkCount ? `${row.junkCount} spam or duplicate left out` : null,
                  ].filter(Boolean).join(' · ') || undefined}
                />
                <Stat
                  label="Cost per lead"
                  value={row?.cpl != null ? fmt(row.cpl) : '—'}
                  sub={row?.cpgl != null ? `${fmt(row.cpgl)} per good lead` : undefined}
                />
                <Stat
                  label="Good leads"
                  value={row?.qualityRate != null ? `${Math.round(row.qualityRate * 100)}%` : '—'}
                  sub={row?.reviewedCount ? `${row.goodCount} of ${row.reviewedCount} marked` : 'None marked yet'}
                />
                <Stat label="Deals · revenue" value={`${row?.convertedCount ?? 0} · ${fmt(row?.convertedRevenue ?? 0)}`} sub={row?.roi != null ? `${times(row.roi)} return` : undefined} />
                <Stat
                  label="Pipeline"
                  value={fmt(row?.pipelineValue ?? 0)}
                  sub={row?.pipelineDeals ? `${row.pipelineDeals} open ${row.pipelineDeals === 1 ? 'deal' : 'deals'}${row?.pipelineRoi != null ? ` · ${times(row.pipelineRoi)} spend` : ''}` : 'No open deals'}
                />
              </div>

              <section>
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-gray-800">
                    Leads {leadsQ.data ? <span className="text-gray-500 font-normal">({leads.length})</span> : null}
                  </h3>
                  {canJudge && id && (
                    <Button size="sm" variant="flat" color="primary" startContent={<FiPlus aria-hidden />} onPress={() => setAddingLeads(true)}>
                      Add leads
                    </Button>
                  )}
                </div>
                <p className="text-xs text-gray-500 mb-2">
                  {canJudge
                    ? 'Mark each lead good fit, not a fit, spam or duplicate. Spam and duplicates leave the lead count and cost per lead.'
                    : 'A lead counts for its main campaign. "Also tagged" leads are shown as assisted and never added.'}
                </p>
                {leadsQ.isLoading ? (
                  <div className="py-8 flex justify-center"><Spinner size="sm" /></div>
                ) : leadsQ.isError ? (
                  <p className="text-sm text-rose-700">{errMsg(leadsQ.error, 'Could not load the leads')}</p>
                ) : leads.length === 0 ? (
                  <p className="text-sm text-gray-500">
                    {hidden > 0 ? 'No leads in your projects.' : 'No leads are tagged to this campaign yet.'}
                  </p>
                ) : (
                  <ul className="divide-y divide-gray-100 border border-gray-100 rounded-lg">
                    {leads.map((l) => {
                      const asset = l.unit
                        ? `${l.unit.building?.name ? `${l.unit.building.name} · ` : ''}Unit ${l.unit.unitNumber}`
                        : l.building?.name ?? null;
                      const leadName = l.name || l.email || l.phone || 'Unnamed lead';
                      return (
                        <li key={l.id}>
                          <Link
                            to={`/leads?lead=${l.id}`}
                            className="flex items-start gap-3 px-3 pt-2.5 pb-2 hover:bg-gray-50 focus-visible:outline-2 focus-visible:outline-blue-500"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                                <span className="font-medium text-gray-900 break-words">{leadName}</span>
                                <Chip size="sm" variant="flat" className="text-[11px]">{statusLabel(l.status)}</Chip>
                                {l.isMain === false && (
                                  <HTooltip size="sm" content="Tagged with this campaign, but another campaign is the lead's main one">
                                    <span><Chip size="sm" variant="bordered" className="text-[11px]">Also tagged</Chip></span>
                                  </HTooltip>
                                )}
                              </div>
                              <p className="text-xs text-gray-600 mt-0.5 break-words">
                                {l.project?.name}{asset ? ` · ${asset}` : ''}
                              </p>
                              <p className="text-xs text-gray-500 mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5">
                                <span className="inline-flex items-center gap-1"><FiUser aria-hidden className="shrink-0" />{l.assignedUser?.name ?? 'Unassigned'}</span>
                                <span>Added {fmtDate(l.createdAt)}</span>
                              </p>
                              {l.convertedToSale && (
                                <p className="text-xs text-emerald-800 mt-1">
                                  Sale · {SALE_STATUS_LABEL[l.convertedToSale.status] ?? l.convertedToSale.status}
                                  {l.convertedToSale.salePrice != null ? ` · ${fmt(l.convertedToSale.salePrice)}` : ''}
                                </p>
                              )}
                            </div>
                            <FiChevronRight aria-hidden className="text-gray-400 mt-1 shrink-0" />
                          </Link>
                          <div className="px-3 pb-2.5">
                            <LeadQualityBar leadId={l.id} quality={l.quality ?? null} reason={l.qualityReason ?? null} canEdit={canJudge} leadName={leadName} />
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
                {hidden > 0 && (
                  <p className="text-xs text-gray-500 mt-2">
                    {hidden} more {hidden === 1 ? 'lead is' : 'leads are'} in projects you're not a member of.
                  </p>
                )}
              </section>

              <section>
                <h3 className="text-sm font-semibold text-gray-800 mb-1">
                  Deals credited {leadsQ.data ? <span className="text-gray-500 font-normal">({deals.length})</span> : null}
                </h3>
                <p className="text-xs text-gray-500 mb-2">
                  Sales and leases that name this campaign. Revenue counts closed sales and the first
                  year of rent on signed leases.
                </p>
                {leadsQ.isLoading ? null : deals.length === 0 ? (
                  <p className="text-sm text-gray-500">
                    {hiddenDeals > 0 ? 'No deals in your projects.' : 'No sale or lease is credited to this campaign yet.'}
                  </p>
                ) : (
                  <ul className="divide-y divide-gray-100 border border-gray-100 rounded-lg">
                    {deals.map((d) => {
                      const asset = d.unit
                        ? `${d.unit.building?.name ? `${d.unit.building.name} · ` : ''}Unit ${d.unit.unitNumber}`
                        : d.building?.name ?? 'No unit';
                      const href = d.projectId && d.unit
                        ? `/projects/${d.projectId}/units/${d.unit.id}`
                        : d.projectId && d.building
                          ? `/projects/${d.projectId}/buildings/${d.building.id}`
                          : null;
                      const body = (
                        <div className="flex items-start gap-3 px-3 py-2.5">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                              <Chip size="sm" variant="flat" color={d.kind === 'SALE' ? 'primary' : 'secondary'} className="text-[11px]">
                                {d.kind === 'SALE' ? 'Sale' : 'Lease'}
                              </Chip>
                              <span className="font-medium text-gray-900 break-words">{d.party || 'Unnamed'}</span>
                              <Chip size="sm" variant="flat" className="text-[11px]">
                                {d.kind === 'SALE'
                                  ? (SALE_STATUS_LABEL[d.status] ?? d.status)
                                  : String(d.status).charAt(0) + String(d.status).slice(1).toLowerCase()}
                              </Chip>
                            </div>
                            <p className="text-xs text-gray-600 mt-0.5 break-words">{asset}</p>
                            <p className="text-xs text-gray-500 mt-0.5 flex flex-wrap gap-x-3">
                              {d.kind === 'SALE'
                                ? <span>{d.amount != null ? fmt(d.amount) : 'No price'}</span>
                                : <span>{fmt(d.monthlyRent ?? 0)}/mo · {fmt(d.amount ?? 0)} first year</span>}
                              {d.date && <span>{d.kind === 'SALE' ? 'Closing' : 'Starts'} {fmtDate(d.date)}</span>}
                            </p>
                          </div>
                          {href && <FiChevronRight aria-hidden className="text-gray-400 mt-1 shrink-0" />}
                        </div>
                      );
                      return (
                        <li key={`${d.kind}-${d.id}`}>
                          {href
                            ? <Link to={href} className="block hover:bg-gray-50 focus-visible:outline-2 focus-visible:outline-blue-500">{body}</Link>
                            : body}
                        </li>
                      );
                    })}
                  </ul>
                )}
                {hiddenDeals > 0 && (
                  <p className="text-xs text-gray-500 mt-2">
                    {hiddenDeals} more {hiddenDeals === 1 ? 'deal is' : 'deals are'} in projects you're not a member of.
                  </p>
                )}
              </section>

              <section>
                {/* It said "No spend recorded" beside a Spend figure built from daily numbers
                    (design audit, 9 Dec 2026). This list is only the one-off entries. */}
                <h3 className="text-sm font-semibold text-gray-800">One-off spend entries</h3>
                <p className="text-xs text-gray-500 mb-2">
                  {monthlyCadence
                    ? 'The monthly fee (added on the 1st), print, events and other costs.'
                    : 'Monthly fees, print, events. Day-by-day ad spend is on the Daily tab.'}
                </p>
                {detailQ.isLoading ? (
                  <div className="py-4 flex justify-center"><Spinner size="sm" /></div>
                ) : spend.length === 0 ? (
                  <p className="text-sm text-gray-500">None yet.</p>
                ) : (
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="text-xs text-gray-500 border-b border-gray-100">
                        <th className="text-left py-1.5 pr-3 font-medium">Date</th>
                        <th className="text-left py-1.5 pr-3 font-medium">Source</th>
                        <th className="text-left py-1.5 pr-3 font-medium">Recorded by</th>
                        <th className="text-right py-1.5 font-medium">Amount</th>
                      </tr>
                    </thead>
                    <tbody>
                      {spend.map((sp) => (
                        <tr key={sp.id} className="border-b border-gray-50">
                          <td className="py-1.5 pr-3 whitespace-nowrap">{fmtDate(sp.spentOn)}</td>
                          <td className="py-1.5 pr-3">{String(sp.source).replace(/_/g, ' ').toLowerCase()}</td>
                          <td className="py-1.5 pr-3">{sp.recordedByUser?.name ?? '—'}</td>
                          <td className="py-1.5 text-right tabular-nums">{fmt(Number(sp.amount))}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </section>
              </>
              )}
            </DrawerBody>
          </>
        )}
      </DrawerContent>
    </Drawer>
    </>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-lg bg-gray-50 px-3 py-2">
      <p className="text-[11px] uppercase tracking-wide text-gray-500">{label}</p>
      <p className="text-base font-semibold text-gray-900 tabular-nums">{value}</p>
      {sub && <p className="text-[11px] text-gray-600 mt-0.5">{sub}</p>}
    </div>
  );
}
