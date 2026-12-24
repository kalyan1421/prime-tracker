import { useState } from 'react';
import { Button, Checkbox, Chip, Select, SelectItem, addToast } from '@heroui/react';
import { FiGlobe } from 'react-icons/fi';
import { useAssignWebsiteInquiry, useDismissWebsiteInquiry, useWebsiteInquiries } from '../hooks/useApi';
import { errMsg } from '../utils/fmt';

const FORM_LABELS: Record<string, string> = {
  contact: 'Contact', interiors: 'Interiors', franchise: 'Franchise', collab: 'Collaboration',
  invest: 'Investment', brochure: 'Brochure request',
};

const detailLabel = (key: string) => {
  const words = key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/**
 * Forms from the public website that name no property we can match, so nobody but a person
 * can say which project they belong to. Forms that do name one are already in the list
 * below. Renders nothing when the list is empty.
 */
export function WebsiteInquiriesPanel({ projects }: { projects?: any[] }) {
  const { data } = useWebsiteInquiries();
  const items: any[] = Array.isArray(data) ? data : [];
  if (items.length === 0) return null;

  return (
    <section aria-label="Website inquiries" className="mb-3 rounded-lg border border-blue-200 bg-blue-50/50">
      <header className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2 border-b border-blue-200">
        <FiGlobe className="text-blue-600" aria-hidden="true" />
        <h2 className="text-sm font-semibold text-gray-900">Website inquiries</h2>
        <Chip size="sm" variant="flat" color="primary">{items.length}</Chip>
        <p className="text-xs text-gray-600">Pick a project to add each one to your leads.</p>
      </header>
      <ul className="divide-y divide-blue-100 max-h-80 overflow-y-auto">
        {items.map((q) => <InquiryRow key={q.id} inquiry={q} projects={projects ?? []} />)}
      </ul>
    </section>
  );
}

function InquiryRow({ inquiry: q, projects }: { inquiry: any; projects: any[] }) {
  const assign = useAssignWebsiteInquiry();
  const dismiss = useDismissWebsiteInquiry();
  const [projectId, setProjectId] = useState('');
  const [remember, setRemember] = useState(false);
  const busy = assign.isPending || dismiss.isPending;

  const add = async () => {
    try {
      await assign.mutateAsync({ id: q.id, projectId, ...(remember ? { remember } : {}) });
      addToast({ title: `${q.name} added to leads`, color: 'success' });
    } catch (e) {
      addToast({ title: errMsg(e, 'Could not add this inquiry'), color: 'danger' });
    }
  };
  const remove = async () => {
    try {
      await dismiss.mutateAsync(q.id);
      addToast({ title: 'Inquiry dismissed', color: 'success' });
    } catch (e) {
      addToast({ title: errMsg(e, 'Could not dismiss this inquiry'), color: 'danger' });
    }
  };

  const about = [q.propertyName, q.unitLabel && `Unit ${q.unitLabel}`, q.buildingLabel].filter(Boolean).join(' · ');
  const details = Object.entries(q.details ?? {}).filter(([, v]) => v !== null && v !== undefined && v !== '');

  return (
    <li className="flex flex-col md:flex-row md:items-start gap-3 px-3 py-3">
      <div className="flex-1 min-w-0">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-sm font-medium text-gray-900 break-words">{q.name}</span>
          <Chip size="sm" variant="flat">{FORM_LABELS[q.form] ?? q.form}</Chip>
          <span className="text-xs text-gray-600 tabular-nums">
            {new Date(q.submittedAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
          </span>
        </div>
        <p className="text-xs text-gray-700 mt-0.5 break-words">
          <a className="text-blue-700 hover:underline" href={`mailto:${q.email}`}>{q.email}</a>
          {q.phone && <> · <a className="text-blue-700 hover:underline" href={`tel:${q.phone}`}>{q.phone}</a></>}
        </p>
        {about && <p className="text-xs text-gray-700 mt-1">{about}</p>}
        {details.length > 0 && (
          <p className="text-xs text-gray-700 mt-1 break-words">
            {details.map(([k, v]) => `${detailLabel(k)}: ${String(v)}`).join(' · ')}
          </p>
        )}
        {q.message && <p className="text-sm text-gray-800 mt-1 whitespace-pre-wrap break-words">{q.message}</p>}
      </div>
      <div className="flex flex-col gap-2 w-full md:w-72 shrink-0">
        <Select
          size="sm"
          aria-label={`Project for ${q.name}`}
          placeholder="Choose a project"
          selectedKeys={projectId ? new Set([projectId]) : new Set()}
          onSelectionChange={(keys) => setProjectId((Array.from(keys)[0] as string) || '')}
        >
          {projects.map((p: any) => <SelectItem key={p.id} textValue={p.name}>{p.name}</SelectItem>)}
        </Select>
        {q.propertySlug && (
          <Checkbox size="sm" isSelected={remember} onValueChange={setRemember}>
            <span className="text-xs">Always use it for {q.propertyName ?? q.propertySlug}</span>
          </Checkbox>
        )}
        <div className="flex items-center gap-2">
          <Button size="sm" color="primary" onPress={add} isDisabled={!projectId || busy} isLoading={assign.isPending}>
            Add to leads
          </Button>
          <Button size="sm" variant="light" onPress={remove} isDisabled={busy} aria-label={`Dismiss inquiry from ${q.name}`}>
            Dismiss
          </Button>
        </div>
      </div>
    </li>
  );
}
