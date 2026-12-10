import { useEffect, useState } from 'react';
import {
  Button, Chip, ModalBody, ModalContent, ModalFooter, ModalHeader, addToast,
} from '@heroui/react';
import { Modal } from './AppModal';
import { useBulkTagLeads, useCampaigns } from '../hooks/useApi';
import { errMsg } from '../utils/fmt';
import { channelLabel } from '../utils/channels';
import { SourceSearch } from './LeadSourcePicker';

type Pick = { campaignId: string } | { source: string };
const keyOf = (p: Pick) => ('campaignId' in p ? `c:${p.campaignId}` : `s:${p.source}`);

/**
 * Tag many leads at once (December plan, phase 2): after a campaign runs, the leads it
 * brought in are usually already in the list under some other source, and tagging them
 * one panel at a time is the job nobody finishes.
 *
 * One list of campaigns and sources since 10 Dec 2026, as in the lead form.
 *
 * Adds only. Nothing a lead already carries is removed, and each lead keeps its main
 * campaign; a lead with no campaign yet takes the first one picked as its main, and that
 * campaign's channel as its main source.
 */
export function BulkTagLeadsModal({
  isOpen, onClose, leadIds, onDone,
}: {
  isOpen: boolean;
  onClose: () => void;
  leadIds: string[];
  onDone?: () => void;
}) {
  const bulkTag = useBulkTagLeads();
  const { data: campaignsData } = useCampaigns();
  const campaigns: any[] = (campaignsData as any[]) || [];
  // In the order picked: the first campaign is the one a lead with no campaign takes as main.
  const [picked, setPicked] = useState<Pick[]>([]);

  useEffect(() => {
    if (isOpen) setPicked([]);
  }, [isOpen]);

  const n = leadIds.length;
  const campaignIds = picked.flatMap((p) => ('campaignId' in p ? [p.campaignId] : []));
  const sources = picked.flatMap((p) => ('source' in p ? [p.source] : []));

  const submit = async () => {
    try {
      const res = await bulkTag.mutateAsync({
        leadIds,
        ...(campaignIds.length ? { campaignIds } : {}),
        ...(sources.length ? { sources } : {}),
      });
      addToast({ title: `Tagged ${res.updated} lead${res.updated === 1 ? '' : 's'}`, color: 'success' });
      onDone?.();
      onClose();
    } catch (e) {
      addToast({ title: errMsg(e, 'Could not tag these leads'), color: 'danger' });
    }
  };

  const labelOf = (p: Pick) => {
    if ('source' in p) return channelLabel(p.source, null, true);
    return campaigns.find((c) => c.id === p.campaignId)?.name ?? 'Campaign';
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} size="md" scrollBehavior="inside">
      <ModalContent>
        <ModalHeader>Tag {n} lead{n === 1 ? '' : 's'}</ModalHeader>
        <ModalBody>
          <p className="text-xs text-gray-600">
            Adds to the selected leads. Nothing they already have is removed, and each keeps
            its main source. A lead with no campaign yet gets the first campaign you pick as its main.
          </p>
          <SourceSearch
            label="Search campaigns and sources"
            campaigns={campaigns}
            exclude={picked.map(keyOf)}
            onPick={(p) => setPicked((prev) => [...prev, p])}
          />
          {picked.length > 0 && (
            <div className="flex flex-wrap gap-1.5" aria-label="To add">
              {picked.map((p) => (
                <Chip
                  key={keyOf(p)}
                  size="sm"
                  variant="flat"
                  color={'campaignId' in p ? 'primary' : 'default'}
                  onClose={() => setPicked((prev) => prev.filter((x) => keyOf(x) !== keyOf(p)))}
                >
                  {labelOf(p)}
                </Chip>
              ))}
            </div>
          )}
        </ModalBody>
        <ModalFooter>
          <Button size="sm" variant="light" onPress={onClose}>Cancel</Button>
          <Button size="sm" color="primary" onPress={submit} isDisabled={picked.length === 0 || n === 0} isLoading={bulkTag.isPending}>
            Add tags
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
