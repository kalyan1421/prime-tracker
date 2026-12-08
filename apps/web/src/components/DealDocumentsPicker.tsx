/**
 * Attach paperwork while ADDING a sale or lease (client, 8 Dec 2026).
 *
 * Until now a document could only be added to a deal after it existed — from the sale's
 * Edit dialog or the project's Documents tab — so the LOI, agreement or deed in hand when
 * the deal was entered had to be uploaded in a second trip, and often wasn't.
 *
 * Files are held in the form and uploaded right after the deal is saved, because a
 * document attaches to a record that exists. A sale's files go on the sale (the stage gate
 * counts them there) and the server also files them on its unit and project. A lease's
 * files go on its unit (or building) and project: documents have no lease link yet.
 *
 * One upload failing never undoes the deal: the caller reports which files didn't make it.
 */
import { useRef } from 'react';
import { Button, Select, SelectItem } from '@heroui/react';
import { FiPaperclip, FiX, FiFileText } from 'react-icons/fi';
import api from '../lib/api';

export interface PendingDealDoc {
  /** Local key only. */
  key: string;
  file: File;
  category: string;
}

export const SALE_DOC_CATEGORIES: { value: string; label: string }[] = [
  { value: 'LOI', label: 'LOI' },
  { value: 'BOOKING_AGREEMENT', label: 'Booking / purchase agreement' },
  { value: 'CONTRACT', label: 'Contract' },
  { value: 'RECEIPT', label: 'Payment receipt' },
  { value: 'DEED', label: 'Deed' },
  { value: 'NOC', label: 'NOC' },
  { value: 'POSSESSION_CERTIFICATE', label: 'Possession certificate' },
  { value: 'GENERAL', label: 'Other' },
];

export const LEASE_DOC_CATEGORIES: { value: string; label: string }[] = [
  { value: 'CONTRACT', label: 'Lease agreement' },
  { value: 'LOI', label: 'LOI' },
  { value: 'RECEIPT', label: 'Deposit / payment receipt' },
  { value: 'LEGAL', label: 'Legal (guaranty, estoppel…)' },
  { value: 'GENERAL', label: 'Other' },
];

/** The paperwork a sale at this stage most likely arrived with — just the first pick. */
export function defaultSaleDocCategory(status: string | undefined): string {
  switch (status) {
    case 'UNDER_CONTRACT': return 'BOOKING_AGREEMENT';
    case 'CLOSED': return 'DEED';
    default: return 'LOI';
  }
}

function sizeLabel(bytes: number) {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function DealDocumentsPicker({
  value,
  onChange,
  categories,
  defaultCategory,
  required = [],
  requiredFor,
  isDisabled,
}: {
  value: PendingDealDoc[];
  onChange: (docs: PendingDealDoc[]) => void;
  categories: { value: string; label: string }[];
  defaultCategory: string;
  /** Categories the chosen stage expects (the sale stage gate). Shown as a checklist. */
  required?: string[];
  /** The stage those are for, worded for the user ("closed"). */
  requiredFor?: string;
  isDisabled?: boolean;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const labelOf = (c: string) => categories.find((x) => x.value === c)?.label ?? c;
  const attached = new Set(value.map((d) => d.category));

  const add = (files: FileList | null) => {
    if (!files?.length) return;
    const added = Array.from(files).map((file) => ({
      key: `${file.name}-${file.size}-${file.lastModified}-${Math.random().toString(36).slice(2, 8)}`,
      file,
      category: defaultCategory,
    }));
    onChange([...value, ...added]);
  };

  return (
    <div className="rounded-lg border border-gray-200 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-medium text-gray-800">Documents <span className="font-normal text-gray-500">(optional)</span></p>
          <p className="text-xs text-gray-500">LOI, agreement, deed, receipts. They upload when you save.</p>
        </div>
        <Button
          size="sm"
          variant="flat"
          startContent={<FiPaperclip aria-hidden />}
          onPress={() => inputRef.current?.click()}
          isDisabled={isDisabled}
        >
          Attach files
        </Button>
        <input
          ref={inputRef}
          type="file"
          multiple
          className="hidden"
          onChange={(e) => { add(e.target.files); e.target.value = ''; }}
        />
      </div>

      {required.length > 0 && (
        <p className="mt-2 text-xs text-gray-600">
          {requiredFor ? `Needed for ${requiredFor}: ` : 'Needed: '}
          {required.map((c, i) => (
            <span key={c}>
              {i > 0 ? ', ' : ''}
              <span className={attached.has(c) ? 'text-emerald-700' : 'text-amber-800'}>
                {labelOf(c)} {attached.has(c) ? '(attached)' : '(not attached)'}
              </span>
            </span>
          ))}
        </p>
      )}

      {value.length > 0 && (
        <ul className="mt-3 space-y-2">
          {value.map((d) => (
            <li key={d.key} className="flex flex-col sm:flex-row sm:items-center gap-2">
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <FiFileText aria-hidden className="shrink-0 text-gray-400" />
                <span className="truncate text-sm text-gray-800" title={d.file.name}>{d.file.name}</span>
                <span className="shrink-0 text-xs text-gray-500">{sizeLabel(d.file.size)}</span>
              </div>
              <div className="flex items-center gap-1">
                <Select
                  size="sm"
                  aria-label={`Document type for ${d.file.name}`}
                  className="w-full sm:w-56"
                  selectedKeys={new Set([d.category])}
                  onSelectionChange={(k) => {
                    const next = Array.from(k)[0] as string | undefined;
                    if (next) onChange(value.map((x) => (x.key === d.key ? { ...x, category: next } : x)));
                  }}
                  isDisabled={isDisabled}
                >
                  {categories.map((c) => <SelectItem key={c.value}>{c.label}</SelectItem>)}
                </Select>
                <Button
                  size="sm"
                  variant="light"
                  isIconOnly
                  aria-label={`Remove ${d.file.name}`}
                  onPress={() => onChange(value.filter((x) => x.key !== d.key))}
                  isDisabled={isDisabled}
                >
                  <FiX aria-hidden />
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * Upload the held files against the deal that was just saved. Sequential, so a slow
 * connection doesn't open eight uploads at once, and every file is attempted even after
 * one fails. Returns the names that failed.
 */
export async function uploadDealDocuments(
  docs: PendingDealDoc[],
  target: { saleId: string } | { projectId?: string; unitId?: string; buildingId?: string },
): Promise<string[]> {
  const failed: string[] = [];
  for (const d of docs) {
    const fd = new FormData();
    fd.append('file', d.file);
    fd.append('category', d.category);
    for (const [k, v] of Object.entries(target)) if (v) fd.append(k, v);
    try {
      // Content-Type left to the browser so it adds the multipart boundary.
      await api.post('/documents', fd);
    } catch {
      failed.push(d.file.name);
    }
  }
  return failed;
}

/** Whether the held files cover every category in `required`. */
export function coversCategories(docs: PendingDealDoc[], required: string[]): boolean {
  const have = new Set(docs.map((d) => d.category));
  return required.every((c) => have.has(c));
}

/** Toast-ready sentence for files that didn't upload after the deal itself saved. */
export function failedUploadsMessage(kind: 'sale' | 'lease', failed: string[]): string {
  const where = kind === 'sale' ? "the sale's Edit dialog" : "the unit's Documents tab";
  return `${kind === 'sale' ? 'Sale' : 'Lease'} saved, but ${failed.length === 1 ? `"${failed[0]}" didn't` : `${failed.length} files didn't`} upload. Add ${failed.length === 1 ? 'it' : 'them'} from ${where}.`;
}
