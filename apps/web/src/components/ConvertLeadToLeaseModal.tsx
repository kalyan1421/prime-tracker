import { useEffect, useMemo, useState } from 'react';
import {
  Button, Input, ModalBody, ModalContent, ModalFooter, ModalHeader, Radio, RadioGroup,
  Select, SelectItem, addToast,
} from '@heroui/react';
import { Modal } from './AppModal';
import { useBuildings, useConvertLeadToLease, useUnits } from '../hooks/useApi';
import { campaignTags } from '../utils/leadTags';
import { errMsg } from '../utils/fmt';

/** Units a new lease can't go on: someone already owns or occupies them. */
const UNLEASABLE = new Set(['SOLD', 'LEASED', 'OCCUPIED']);

/**
 * Turn a lead into a lease (December plan, phase 2). A lead could only become a sale, so
 * a tenant that a campaign or broker brought in was never credited to either.
 *
 * Asks only what a lease can't be created without. Everything else (escalations, NNN,
 * deposit, commission basis) is filled in on the lease afterwards, the same as a lease
 * entered on the Leases tab, because the lease goes through the same checks.
 */
export function ConvertLeadToLeaseModal({
  isOpen, onClose, lead,
}: { isOpen: boolean; onClose: () => void; lead: any }) {
  const convert = useConvertLeadToLease();
  const { data: unitsData } = useUnits(lead?.projectId || '');
  const { data: buildingsData } = useBuildings(lead?.projectId || '');
  const units = ((unitsData as any[]) || []).filter((u) => !UNLEASABLE.has(u.status));
  const buildings: any[] = (buildingsData as any[]) || [];

  const blank = () => ({
    scope: lead?.buildingId && !lead?.unitId ? 'BUILDING' : 'UNIT',
    unitId: lead?.unitId || '',
    buildingId: lead?.buildingId || '',
    tenantName: lead?.name || '',
    monthlyRent: '',
    leaseStart: '',
    leaseEnd: '',
    status: 'DRAFT',
  });
  const [form, setForm] = useState(blank);
  useEffect(() => {
    if (isOpen) setForm(blank());
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, lead?.id]);
  const set = (k: string, v: string) => setForm((f) => ({ ...f, [k]: v }));

  const mainCampaign = useMemo(() => {
    const t = lead ? campaignTags(lead).find((x) => x.isPrimary) : undefined;
    return t?.campaign?.name ?? lead?.campaign?.name ?? null;
  }, [lead]);

  const datesBackwards = !!form.leaseStart && !!form.leaseEnd && form.leaseEnd <= form.leaseStart;
  const ready = !!form.tenantName.trim()
    && Number(form.monthlyRent) > 0
    && !!form.leaseStart && !!form.leaseEnd && !datesBackwards
    && (form.scope === 'UNIT' ? !!form.unitId : !!form.buildingId);

  const submit = async () => {
    try {
      await convert.mutateAsync({
        id: lead.id,
        data: {
          ...(form.scope === 'UNIT' ? { unitId: form.unitId } : { buildingId: form.buildingId }),
          tenantName: form.tenantName.trim(),
          monthlyRent: Number(form.monthlyRent),
          leaseStart: form.leaseStart,
          leaseEnd: form.leaseEnd,
          status: form.status,
        },
      });
      addToast({ title: 'Lead converted to a lease', color: 'success' });
      onClose();
    } catch (e) {
      addToast({ title: errMsg(e, 'Could not convert this lead'), color: 'danger' });
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} size="md" scrollBehavior="inside">
      <ModalContent>
        <ModalHeader>Convert lead to lease</ModalHeader>
        <ModalBody>
          <p className="text-xs text-gray-600">
            Creates the lease and marks the lead Converted.
            {mainCampaign ? <> It is credited to <span className="font-medium">{mainCampaign}</span></> : ' No campaign is credited'}
            {lead?.broker ? <> and broker <span className="font-medium">{lead.broker.name}</span>.</> : '.'}
            {' '}Rent steps, deposit and commission are added on the lease afterwards.
          </p>
          <RadioGroup
            size="sm"
            orientation="horizontal"
            label="Lease of"
            value={form.scope}
            onValueChange={(v) => set('scope', v)}
          >
            <Radio value="UNIT">A unit</Radio>
            <Radio value="BUILDING">A whole building</Radio>
          </RadioGroup>
          {form.scope === 'UNIT' ? (
            <Select
              size="sm"
              label="Unit *"
              selectedKeys={form.unitId ? [form.unitId] : []}
              onSelectionChange={(k) => set('unitId', (Array.from(k)[0] as string) || '')}
              description={units.length === 0 ? 'No unit on this project is free to lease.' : 'Sold, leased and occupied units are left out.'}
            >
              {units.map((u: any) => {
                const text = `${u.unitNumber}${u.building?.name ? ` — ${u.building.name}` : ''} (${String(u.status).replace('_', ' ')})`;
                return <SelectItem key={u.id} textValue={text}>{text}</SelectItem>;
              })}
            </Select>
          ) : (
            <Select
              size="sm"
              label="Building *"
              selectedKeys={form.buildingId ? [form.buildingId] : []}
              onSelectionChange={(k) => set('buildingId', (Array.from(k)[0] as string) || '')}
            >
              {buildings.map((b: any) => <SelectItem key={b.id} textValue={b.name}>{b.name}</SelectItem>)}
            </Select>
          )}
          <Input size="sm" label="Tenant name *" value={form.tenantName} onChange={(e) => set('tenantName', e.target.value)} />
          <Input
            size="sm" label="Monthly rent ($) *" type="number" min={0}
            value={form.monthlyRent} onChange={(e) => set('monthlyRent', e.target.value)}
          />
          <div className="grid grid-cols-2 gap-3">
            <Input
              size="sm" type="date" label="Lease start *" labelPlacement="outside" placeholder=" "
              value={form.leaseStart} onChange={(e) => set('leaseStart', e.target.value)}
            />
            <Input
              size="sm" type="date" label="Lease end *" labelPlacement="outside" placeholder=" "
              value={form.leaseEnd} onChange={(e) => set('leaseEnd', e.target.value)}
              isInvalid={datesBackwards}
              errorMessage={datesBackwards ? 'Ends before it starts' : undefined}
            />
          </div>
          <RadioGroup
            size="sm"
            label="Stage"
            value={form.status}
            onValueChange={(v) => set('status', v)}
          >
            <Radio value="DRAFT" description="Terms agreed, not signed yet">Draft</Radio>
            <Radio value="ACTIVE" description="Signed and running">Active</Radio>
          </RadioGroup>
        </ModalBody>
        <ModalFooter>
          <Button size="sm" variant="light" onPress={onClose}>Cancel</Button>
          <Button size="sm" color="success" onPress={submit} isDisabled={!ready} isLoading={convert.isPending}>
            Convert to lease
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
