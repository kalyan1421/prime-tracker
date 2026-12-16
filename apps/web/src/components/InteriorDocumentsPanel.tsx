/**
 * InteriorDocumentsPanel — Scoped document vault for one interior fit-out project.
 *
 * Categories surfaced: DRAWING, CITY_APPROVAL, HANDOVER_CERTIFICATE, CONTRACT, PHOTO, GENERAL.
 * Each category can be "required" by a phase gate — shown with a red dot when missing.
 *
 * Upload flow: multipart POST /documents with interiorProjectId in the body.
 */

import { useRef, useState } from 'react';
import { Button, Chip, Tooltip, Select, SelectItem, addToast } from '@heroui/react';
import {
  FiUpload, FiDownload, FiTrash2, FiFile, FiFileText,
  FiImage, FiAlertCircle, FiCheckCircle, FiFilter,
} from 'react-icons/fi';
import { useInteriorDocuments, useUploadDocument, useDeleteDocument } from '../hooks/useApi';
import { useAuthStore } from '../store/authStore';
import { fmtDate, errMsg } from '../utils/fmt';
import { apiAssetUrl } from '../lib/api';

import { INTERIOR_PHASE_DOCS } from './DocumentGateChip';
import { INTERIOR_PHASES } from '../constants/interior';

// ─── types & config ───────────────────────────────────────────────────────────

type InteriorDocCategory =
  | 'DRAWING'
  | 'CITY_APPROVAL'
  | 'HANDOVER_CERTIFICATE'
  | 'CONTRACT'
  | 'PHOTO'
  | 'GENERAL'
  | 'INVOICE'
  | 'PURCHASE_ORDER';

const CAT_META: Record<InteriorDocCategory, { label: string; color: string; required?: boolean }> = {
  DRAWING:              { label: 'Design Drawing',        color: 'bg-purple-100 text-purple-700' },
  CITY_APPROVAL:        { label: 'City Approval',         color: 'bg-blue-100 text-blue-700',   required: true },
  HANDOVER_CERTIFICATE: { label: 'Handover Certificate',  color: 'bg-green-100 text-green-700', required: true },
  CONTRACT:             { label: 'Contract',              color: 'bg-amber-100 text-amber-700' },
  PHOTO:                { label: 'Site Photo',            color: 'bg-pink-100 text-pink-700' },
  GENERAL:              { label: 'General',               color: 'bg-gray-100 text-gray-600' },
  INVOICE:              { label: 'Invoice',               color: 'bg-emerald-100 text-emerald-700' },
  PURCHASE_ORDER:       { label: 'PO File',               color: 'bg-sky-100 text-sky-700' },
};

const ALL_CATS = Object.keys(CAT_META) as InteriorDocCategory[];
/**
 * Everything but INVOICE can be uploaded from here. An invoice is always attached to a bill —
 * from the Purchase orders or Bills tab — and the API refuses one without a bill. Invoices
 * still list and filter here, for the people allowed to see bills.
 */
// PO files (quote, signed PO) likewise attach from the PO row on the Purchase orders tab.
const UPLOAD_CATS = ALL_CATS.filter((c) => c !== 'INVOICE' && c !== 'PURCHASE_ORDER');

/**
 * Which documents the NEXT phase needs.
 *
 * This used to be a third, hand-written copy of the gate rules and it disagreed with the
 * server: it invented a DRAWING requirement for CITY_APPROVAL that nothing enforces, and
 * hung the CITY_APPROVAL document on HANDOVER when the server actually wants it to enter
 * EXECUTION. So the red "required" dots pointed at the wrong documents in both directions.
 *
 * `INTERIOR_PHASE_DOCS` is the single web-side mirror of
 * `apps/api/src/modules/interior/interior-state-machine.ts` (see the note on its
 * declaration for why the rules are mirrored rather than imported from the API). It is
 * keyed by the phase being ENTERED, so the current phase is stepped forward first.
 */
function requiredForNextPhase(currentPhase?: string): InteriorDocCategory[] {
  if (!currentPhase) return [];
  const i = INTERIOR_PHASES.indexOf(currentPhase as (typeof INTERIOR_PHASES)[number]);
  const next = i >= 0 && i < INTERIOR_PHASES.length - 1 ? INTERIOR_PHASES[i + 1] : undefined;
  return next ? ((INTERIOR_PHASE_DOCS[next] ?? []) as InteriorDocCategory[]) : [];
}

function docIcon(mime = '') {
  if (mime.startsWith('image/')) return <FiImage className="text-pink-400" />;
  if (mime.includes('pdf'))       return <FiFileText className="text-red-400" />;
  return <FiFile className="text-gray-400" />;
}

// ─── component ────────────────────────────────────────────────────────────────

export function InteriorDocumentsPanel({
  interiorProjectId,
  currentPhase,
  projectId,
  invoiceLabels,
}: {
  interiorProjectId: string;
  currentPhase?: string;
  projectId?: string;
  /** Bill id → "Bill BSM-1042 · FIT-0001", shown on each invoice file. */
  invoiceLabels?: Record<string, string>;
}) {
  const { data, isLoading } = useInteriorDocuments(interiorProjectId);
  const upload  = useUploadDocument();
  const del     = useDeleteDocument();
  // The Delete control was rendered unconditionally, so it already 403'd for any role
  // without the permission the endpoint enforces. DELETE /documents/:id now requires
  // 'document:delete', so gate on that.
  const canDelete = useAuthStore((st) => st.hasPermission)('document:delete');

  const fileInputRef    = useRef<HTMLInputElement>(null);
  const pendingCatRef   = useRef<InteriorDocCategory>('GENERAL');

  const [filterCat, setFilterCat]   = useState<InteriorDocCategory | 'ALL'>('ALL');
  const [uploadCat, setUploadCat]   = useState<InteriorDocCategory>('GENERAL');
  const [uploading, setUploading]   = useState(false);

  const docs: any[] = Array.isArray(data) ? data : [];

  // ── gate summary ─────────────────────────────────────────────────────────────
  const uploadedCats = new Set(docs.map((d) => d.category as InteriorDocCategory));
  const requiredForPhase: InteriorDocCategory[] = requiredForNextPhase(currentPhase);
  const missingRequired = requiredForPhase.filter((c) => !uploadedCats.has(c));

  // ── filtered list ─────────────────────────────────────────────────────────────
  const filtered = filterCat === 'ALL' ? docs : docs.filter((d) => d.category === filterCat);

  // ── upload flow ───────────────────────────────────────────────────────────────
  const triggerUpload = (cat: InteriorDocCategory) => {
    pendingCatRef.current = cat;
    fileInputRef.current?.click();
  };

  const handleFileChosen = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    setUploading(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      fd.append('interiorProjectId', interiorProjectId);
      fd.append('category', pendingCatRef.current);
      if (projectId) fd.append('projectId', projectId);
      await upload.mutateAsync(fd);
      addToast({ title: 'Document uploaded', color: 'success' });
    } catch (e2) {
      addToast({ title: errMsg(e2, 'Upload failed'), color: 'danger' });
    } finally {
      setUploading(false);
    }
  };

  const handleDelete = async (id: string) => {
    if (!confirm('Delete this document?')) return;
    try {
      await del.mutateAsync(id);
      addToast({ title: 'Document deleted', color: 'success' });
    } catch (e2) {
      addToast({ title: errMsg(e2, 'Delete failed'), color: 'danger' });
    }
  };

  // ── render ────────────────────────────────────────────────────────────────────
  return (
    <div className="space-y-4">
      {/* hidden file input */}
      <input ref={fileInputRef} type="file" className="hidden" onChange={handleFileChosen} aria-hidden />

      {/* ── phase gate summary ── */}
      {currentPhase && requiredForPhase.length > 0 && (
        <div className={`rounded-xl border p-3 ${missingRequired.length > 0 ? 'border-amber-200 bg-amber-50' : 'border-green-100 bg-green-50'}`}>
          <p className="text-xs font-semibold flex items-center gap-1.5 mb-2 text-gray-600">
            {missingRequired.length > 0
              ? <><FiAlertCircle className="text-amber-500" /> Required for next phase advance</>
              : <><FiCheckCircle className="text-green-500" /> All required docs uploaded</>}
          </p>
          <div className="flex flex-wrap gap-1.5">
            {requiredForPhase.map((cat) => {
              const has = uploadedCats.has(cat);
              return (
                <button
                  key={cat}
                  onClick={() => !has && triggerUpload(cat)}
                  className={`flex items-center gap-1 text-xs px-2.5 py-1 rounded-full transition-colors ${
                    has
                      ? 'bg-green-100 text-green-700'
                      : 'bg-amber-100 text-amber-700 hover:bg-amber-200 cursor-pointer'
                  }`}
                >
                  {has ? <FiCheckCircle size={11} /> : <FiUpload size={11} />}
                  {CAT_META[cat].label}
                  {!has && <span className="font-semibold ml-0.5">↑</span>}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* ── toolbar ── */}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1.5 flex-wrap">
          <FiFilter size={12} className="text-gray-400 shrink-0" />
          {(['ALL', ...ALL_CATS] as const).map((cat) => {
            const count = cat === 'ALL' ? docs.length : docs.filter((d) => d.category === cat).length;
            if (cat !== 'ALL' && count === 0) return null;
            return (
              <button
                key={cat}
                onClick={() => setFilterCat(cat)}
                className={`px-2.5 py-0.5 rounded-full text-xs font-medium transition-colors ${
                  filterCat === cat
                    ? 'bg-blue-600 text-white'
                    : 'bg-gray-100 text-gray-500 hover:bg-gray-200'
                }`}
              >
                {cat === 'ALL' ? `All (${count})` : CAT_META[cat].label}
                {cat !== 'ALL' && count > 0 && ` (${count})`}
              </button>
            );
          })}
        </div>

        {/* quick upload by category */}
        <div className="flex items-center gap-2">
          <Select
            size="sm"
            aria-label="Upload category"
            selectedKeys={[uploadCat]}
            onSelectionChange={(k) => setUploadCat(Array.from(k)[0] as InteriorDocCategory)}
            className="w-40"
          >
            {UPLOAD_CATS.map((c) => <SelectItem key={c}>{CAT_META[c].label}</SelectItem>)}
          </Select>
          <Button
            size="sm" color="primary" startContent={<FiUpload size={13} />}
            isLoading={uploading}
            onPress={() => triggerUpload(uploadCat)}
          >
            Upload
          </Button>
        </div>
      </div>

      {/* ── doc grid ── */}
      {isLoading && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {[1, 2, 3].map((i) => <div key={i} className="h-24 bg-gray-50 rounded-xl animate-pulse" />)}
        </div>
      )}

      {!isLoading && filtered.length === 0 && (
        <div className="rounded-xl border border-dashed border-gray-200 py-10 text-center">
          <FiFile className="mx-auto mb-2 text-xl text-gray-300" />
          <p className="text-sm text-gray-500">
            {filterCat === 'ALL' ? 'No documents uploaded yet.' : `No ${CAT_META[filterCat as InteriorDocCategory]?.label} documents.`}
          </p>
          {filterCat === 'INVOICE' ? (
            <p className="mt-1 text-xs text-gray-500">Invoices are attached to a bill on the Purchase orders or Bills tab.</p>
          ) : (
            <Button
              size="sm" variant="flat" color="primary" className="mt-3"
              startContent={<FiUpload size={12} />}
              onPress={() => triggerUpload(filterCat === 'ALL' ? 'GENERAL' : (filterCat as InteriorDocCategory))}
            >
              Upload first document
            </Button>
          )}
        </div>
      )}

      {!isLoading && filtered.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {filtered.map((doc: any) => {
            const catMeta = CAT_META[doc.category as InteriorDocCategory];
            return (
              <div key={doc.id} className="rounded-xl border border-gray-100 bg-white p-3 flex items-start gap-3 hover:border-gray-200 transition-colors">
                <div className="text-xl mt-0.5 shrink-0">{docIcon(doc.mimeType)}</div>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium text-gray-800 truncate">{doc.fileName}</p>
                  <div className="flex items-center gap-2 mt-1 flex-wrap">
                    {catMeta && (
                      <span className={`text-[11px] px-2 py-0.5 rounded-full font-medium ${catMeta.color}`}>
                        {catMeta.label}
                      </span>
                    )}
                    {doc.fileSize && (
                      <span className="text-[11px] text-gray-500">
                        {(doc.fileSize / 1024).toFixed(0)} KB
                      </span>
                    )}
                  </div>
                  {doc.category === 'INVOICE' && doc.interiorInvoiceId && invoiceLabels?.[doc.interiorInvoiceId] && (
                    <p className="text-[11px] font-medium text-gray-700 mt-1">{invoiceLabels[doc.interiorInvoiceId]}</p>
                  )}
                  <p className="text-[11px] text-gray-500 mt-1">
                    {doc.uploadedBy?.name} · {fmtDate(doc.createdAt)}
                  </p>
                  <div className="flex gap-1.5 mt-2">
                    <a href={apiAssetUrl(doc.fileUrl)} target="_blank" rel="noreferrer">
                      <Button size="sm" variant="flat" startContent={<FiFileText size={11} />} className="h-6 text-[11px]">
                        View
                      </Button>
                    </a>
                    <a href={apiAssetUrl(doc.fileUrl)} download={doc.fileName}>
                      <Button size="sm" variant="flat" startContent={<FiDownload size={11} />} className="h-6 text-[11px]">
                        Download
                      </Button>
                    </a>
                    {canDelete && (
                      <Tooltip content="Delete">
                        <Button
                          size="sm" variant="light" color="danger" isIconOnly className="h-6 w-6 min-w-6"
                          onPress={() => handleDelete(doc.id)}
                          aria-label="Delete document"
                        >
                          <FiTrash2 size={11} />
                        </Button>
                      </Tooltip>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
