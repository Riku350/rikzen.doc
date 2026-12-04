import React, { useState } from 'react';
import { FileText, RotateCcw, Trash2 } from 'lucide-react';
import {
  formatBytes,
  formatTimestamp,
  type VaultDocument,
  type VaultFolder,
} from '../types/vault.ts';
import { ConfirmModal } from './ConfirmModal.tsx';

interface RecycleBinViewProps {
  deletedDocuments: VaultDocument[];
  folders: VaultFolder[];
  onRestore: (doc: VaultDocument) => Promise<void>;
  onPermanentDelete: (docs: VaultDocument[]) => Promise<void>;
}

export const RecycleBinView: React.FC<RecycleBinViewProps> = ({
  deletedDocuments,
  folders,
  onRestore,
  onPermanentDelete,
}) => {
  const [confirmDocs, setConfirmDocs] = useState<VaultDocument[] | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  const folderMap = new Map(folders.map((f) => [f.id, f.name]));
  const totalBinBytes = deletedDocuments.reduce((sum, d) => sum + d.fileSize, 0);

  const handleRestore = async (docItem: VaultDocument) => {
    setBusyId(docItem.id);
    try {
      await onRestore(docItem);
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!confirmDocs) return;
    setDeleting(true);
    try {
      await onPermanentDelete(confirmDocs);
      setConfirmDocs(null);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-extrabold tracking-tight text-[#0B192C] dark:text-white">
            Recycle Bin
          </h1>
          <p className="mt-0.5 text-sm text-slate-500 dark:text-slate-400">
            Deleted documents stay here safely until you restore them or remove them permanently.
          </p>
        </div>

        {deletedDocuments.length > 0 && (
          <button
            type="button"
            onClick={() => setConfirmDocs(deletedDocuments)}
            className="inline-flex h-10 items-center justify-center gap-2 rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/40 px-4 text-xs font-semibold text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-950/70 transition cursor-pointer whitespace-nowrap shrink-0"
          >
            <Trash2 className="h-4 w-4" />
            Empty Recycle Bin ({formatBytes(totalBinBytes)})
          </button>
        )}
      </div>

      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1A2B] overflow-hidden">
        {deletedDocuments.length === 0 ? (
          <div className="px-6 py-16 text-center">
            <Trash2 className="mx-auto h-9 w-9 text-slate-300 dark:text-slate-600" />
            <h2 className="mt-3 font-display text-base font-bold text-[#0B192C] dark:text-white">
              Recycle Bin is empty
            </h2>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
              When you delete a document from your vault, it will appear here so you can restore it
              if needed.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-slate-200 dark:divide-slate-800">
            {deletedDocuments.map((docItem) => (
              <div
                key={docItem.id}
                className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-5 py-4"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400">
                    <FileText className="h-5 w-5" />
                  </div>
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-[#0B192C] dark:text-white">
                      {docItem.name}
                    </p>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-slate-500 dark:text-slate-400">
                      <span>{folderMap.get(docItem.folderId) || 'Previous Folder'}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono uppercase">{docItem.fileExtension}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">{formatBytes(docItem.fileSize)}</span>
                      <span aria-hidden="true">·</span>
                      <span>Deleted {formatTimestamp(docItem.deletedAt)}</span>
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-end gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={busyId === docItem.id}
                    onClick={() => void handleRestore(docItem)}
                    className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 px-3.5 text-xs font-semibold text-[#0B192C] dark:text-white hover:bg-slate-50 dark:hover:bg-slate-800 transition cursor-pointer whitespace-nowrap disabled:opacity-50"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    {busyId === docItem.id ? 'Restoring...' : 'Restore'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDocs([docItem])}
                    className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-rose-200 dark:border-rose-900/60 px-3.5 text-xs font-semibold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition cursor-pointer whitespace-nowrap"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Delete Permanently
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <ConfirmModal
        open={Boolean(confirmDocs)}
        title={
          confirmDocs && confirmDocs.length > 1
            ? `Empty Recycle Bin (${confirmDocs.length} files)?`
            : 'Delete document permanently?'
        }
        description={
          confirmDocs && confirmDocs.length > 1
            ? 'All files in your Recycle Bin will be permanently erased from private storage and cannot be recovered.'
            : `"${confirmDocs?.[0]?.name || 'This document'}" will be permanently erased from private storage and cannot be recovered.`
        }
        confirmLabel="Delete Permanently"
        danger
        loading={deleting}
        onConfirm={handleConfirmDelete}
        onClose={() => setConfirmDocs(null)}
      />
    </div>
  );
};
