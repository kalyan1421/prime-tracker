import { useEffect, useMemo, useState } from 'react';
import {
  Button, Checkbox, Input, ModalBody, ModalContent, ModalFooter, ModalHeader, Spinner, addToast,
} from '@heroui/react';
import { FiSearch } from 'react-icons/fi';
import { Modal } from '../AppModal';
import { useBulkTagLeads, useLeads } from '../../hooks/useApi';
import { useDebounced } from '../../hooks/useDebounced';
import { errMsg, fmtDate } from '../../utils/fmt';
import { campaignTags } from '../../utils/leadTags';
import { channelLabel } from '../../utils/channels';

const SHOWN = 50;

/**
 * Tag leads to this campaign from the campaign's own panel (client, 10 Dec 2026): after a
 * campaign runs, its leads are usually already in the list under some other source. Search
 * by name, phone or email, tick as many as needed, add.
 *
 * Adds only (POST /leads/bulk-tags): nothing a lead has is removed. A lead with no campaign
 * yet takes this one as its main, and this campaign's channel as its main source; a lead
 * that already has a main campaign keeps it and counts here as "also tagged".
 */
export function AddLeadsToCampaignModal({
  isOpen, onClose, campaign,
}: {
  isOpen: boolean;
  onClose: () => void;
  campaign: { id: string; name: string; channel?: string; channelOther?: string | null };
}) {
  const [search, setSearch] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const q = useDebounced(search.trim(), 300);
  useEffect(() => {
    if (isOpen) { setSearch(''); setPicked(new Set()); }
  }, [isOpen]);

  const leadsQ = useLeads(q.length >= 2 ? { search: q } : undefined, isOpen);
  const bulkTag = useBulkTagLeads();

  const { rows, more } = useMemo(() => {
    const all: any[] = Array.isArray(leadsQ.data) ? leadsQ.data : [];
    const notYet = all
      .filter((l) => !campaignTags(l).some((t) => t.campaignId === campaign.id))
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    return { rows: notYet.slice(0, SHOWN), more: Math.max(0, notYet.length - SHOWN) };
  }, [leadsQ.data, campaign.id]);

  const toggle = (id: string) => setPicked((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const submit = async () => {
    try {
      const res = await bulkTag.mutateAsync({ leadIds: [...picked], campaignIds: [campaign.id] });
      addToast({ title: `Added ${res.updated} lead${res.updated === 1 ? '' : 's'} to ${campaign.name}`, color: 'success' });
      onClose();
    } catch (e) {
      addToast({ title: errMsg(e, 'Could not add these leads'), color: 'danger' });
    }
  };

  const n = picked.size;
  const sourceOf = (l: any) => {
    const main = campaignTags(l).find((t) => t.isPrimary);
    return main?.campaign?.name ?? channelLabel(l.source, l.sourceOther, true);
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} size="lg" scrollBehavior="inside">
      <ModalContent>
        <ModalHeader className="flex flex-col gap-0.5">
          <span>Add leads to {campaign.name}</span>
          <span className="text-xs font-normal text-gray-500">
            Leads with no campaign get this one as their main, and {channelLabel(campaign.channel, campaign.channelOther, true) || 'its channel'} as their source.
            Leads that already have a campaign keep it and count here as also tagged.
          </span>
        </ModalHeader>
        <ModalBody>
          <Input
            size="sm"
            autoFocus
            aria-label="Search leads"
            placeholder="Search by name, phone or email"
            startContent={<FiSearch className="text-gray-400" aria-hidden />}
            value={search}
            onValueChange={setSearch}
            isClearable
            onClear={() => setSearch('')}
          />
          <p className="text-xs text-gray-500" aria-live="polite">
            {q.length >= 2 ? 'Matching leads' : 'Newest leads'} not tagged with this campaign yet
            {n > 0 ? ` · ${n} picked` : ''}
          </p>
          {leadsQ.isLoading ? (
            <div className="py-8 flex justify-center"><Spinner size="sm" /></div>
          ) : leadsQ.isError ? (
            <p className="text-sm text-rose-700">{errMsg(leadsQ.error, 'Could not load the leads')}</p>
          ) : rows.length === 0 ? (
            <p className="text-sm text-gray-500 py-4">
              {q.length >= 2 ? 'No lead matches, or every match is already tagged.' : 'Every lead is already tagged with this campaign.'}
            </p>
          ) : (
            <ul className="divide-y divide-gray-100 border border-gray-100 rounded-lg">
              {rows.map((l) => {
                const name = l.name || l.email || l.phone || 'Unnamed lead';
                return (
                  <li key={l.id} className="px-3 py-2 hover:bg-gray-50">
                    <Checkbox
                      size="sm"
                      isSelected={picked.has(l.id)}
                      onValueChange={() => toggle(l.id)}
                      classNames={{ base: 'max-w-full w-full items-start', label: 'w-full min-w-0' }}
                    >
                      <span className="block text-sm text-gray-900 truncate">{name}</span>
                      <span className="block text-xs text-gray-500 truncate">
                        {[l.phone, l.email, l.project?.name, sourceOf(l), `added ${fmtDate(l.createdAt)}`].filter(Boolean).join(' · ')}
                      </span>
                    </Checkbox>
                  </li>
                );
              })}
            </ul>
          )}
          {more > 0 && (
            <p className="text-xs text-gray-500">{more} more — search to narrow the list.</p>
          )}
        </ModalBody>
        <ModalFooter>
          <Button size="sm" variant="light" onPress={onClose}>Cancel</Button>
          <Button size="sm" color="primary" onPress={submit} isDisabled={n === 0} isLoading={bulkTag.isPending}>
            {n > 0 ? `Add ${n} lead${n === 1 ? '' : 's'}` : 'Add leads'}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
