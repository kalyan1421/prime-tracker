import { useEffect, useState } from 'react';
import {
  Button, ModalBody, ModalContent, ModalFooter, ModalHeader, Select, SelectItem, addToast,
} from '@heroui/react';
import { Modal } from './AppModal';
import { useBulkTagLeads, useCampaigns } from '../hooks/useApi';
import { errMsg } from '../utils/fmt';
import { channelLabel } from '../utils/channels';

/**
 * Tag many leads at once (December plan, phase 2): after a campaign runs, the leads it
 * brought in are usually already in the list under some other source, and tagging them
 * one panel at a time is the job nobody finishes.
 *
 * Adds only. Nothing a lead already carries is removed, and each lead keeps its main
 * campaign; a lead with no campaign yet takes the first one picked as its main.
 */
export function BulkTagLeadsModal({
  isOpen, onClose, leadIds, sourceLabels, allSources, onDone,
}: {
  isOpen: boolean;
  onClose: () => void;
  leadIds: string[];
  sourceLabels: Record<string, string>;
  allSources: string[];
  onDone?: () => void;
}) {
  const bulkTag = useBulkTagLeads();
  const { data: campaignsData } = useCampaigns();
  const campaigns = ((campaignsData as any[]) || [])
    .slice()
    .sort((a, b) => String(a.name).localeCompare(String(b.name)));
  const [campaignIds, setCampaignIds] = useState<string[]>([]);
  const [sources, setSources] = useState<string[]>([]);

  useEffect(() => {
    if (isOpen) { setCampaignIds([]); setSources([]); }
  }, [isOpen]);

  const n = leadIds.length;
  const nothing = campaignIds.length === 0 && sources.length === 0;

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

  return (
    <Modal isOpen={isOpen} onClose={onClose} size="md" scrollBehavior="inside">
      <ModalContent>
        <ModalHeader>Tag {n} lead{n === 1 ? '' : 's'}</ModalHeader>
        <ModalBody>
          <p className="text-xs text-gray-600">
            Adds to the selected leads. Nothing they already have is removed, and each keeps
            its main campaign. A lead with no campaign yet gets the first one you pick as its main.
          </p>
          {campaigns.length > 0 && (
            <Select
              size="sm"
              label="Campaigns"
              selectionMode="multiple"
              placeholder="Pick one or more"
              selectedKeys={new Set(campaignIds)}
              // Keep the order they were picked in: the first is the one a lead with no
              // campaign takes as its main.
              onSelectionChange={(keys) => {
                const next = Array.from(keys).map(String);
                setCampaignIds((prev) => [
                  ...prev.filter((id) => next.includes(id)),
                  ...next.filter((id) => !prev.includes(id)),
                ]);
              }}
            >
              {campaigns.map((c: any) => (
                <SelectItem key={c.id} textValue={c.name}>
                  {c.name}{c.channel ? ` · ${channelLabel(c.channel, c.channelOther, true)}` : ''}
                </SelectItem>
              ))}
            </Select>
          )}
          <Select
            size="sm"
            label="Sources"
            selectionMode="multiple"
            placeholder="Pick one or more"
            selectedKeys={new Set(sources)}
            onSelectionChange={(keys) => setSources(Array.from(keys).map(String))}
          >
            {allSources.map((s) => (
              <SelectItem key={s} textValue={sourceLabels[s] || s}>{sourceLabels[s] || s}</SelectItem>
            ))}
          </Select>
        </ModalBody>
        <ModalFooter>
          <Button size="sm" variant="light" onPress={onClose}>Cancel</Button>
          <Button size="sm" color="primary" onPress={submit} isDisabled={nothing || n === 0} isLoading={bulkTag.isPending}>
            Add tags
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
