import React, { useEffect, useState } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import {
  FOLDER_ICON_OPTIONS,
  VALIDATION_LIMITS,
  type FolderIconKey,
  type VaultFolder,
} from '../types/vault.ts';
import { FolderIcon } from './FolderIcon.tsx';

interface FolderEditorModalProps {
  open: boolean;
  folder: VaultFolder | null; // null = create mode
  onSave: (data: { name: string; icon: FolderIconKey }) => Promise<void>;
  onClose: () => void;
}

export const FolderEditorModal: React.FC<FolderEditorModalProps> = ({
  open,
  folder,
  onSave,
  onClose,
}) => {
  const [name, setName] = useState('');
  const [icon, setIcon] = useState<FolderIconKey>('folder');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setName(folder?.name ?? '');
      setIcon((folder?.icon as FolderIconKey) ?? 'folder');
      setError(null);
    }
  }, [open, folder]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setError('Enter a folder name.');
      return;
    }
    if (trimmed.length > VALIDATION_LIMITS.folderNameMax) {
      setError(`Folder name must be under ${VALIDATION_LIMITS.folderNameMax} characters.`);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onSave({ name: trimmed, icon });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save folder.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={folder ? 'Edit Folder' : 'New Folder'}
    >
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1A2B] p-6"
      >
        <div className="flex items-center justify-between gap-4">
          <h2 className="font-display text-lg font-bold text-[#0B192C] dark:text-white">
            {folder ? 'Edit Folder' : 'Create Custom Folder'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            aria-label="Close modal"
            className="rounded-lg p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-5 space-y-5">
          <div>
            <label
              htmlFor="folder-name-input"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
            >
              Folder Name
            </label>
            <input
              id="folder-name-input"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={VALIDATION_LIMITS.folderNameMax}
              placeholder="e.g. Tax Returns, Insurance Policies"
              autoFocus
              className="mt-1.5 w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#07101D] px-3.5 py-2.5 text-sm text-[#0B192C] dark:text-white focus:border-[#2563EB] focus:outline-none"
            />
          </div>

          <div>
            <p className="text-xs font-semibold text-slate-700 dark:text-slate-300">
              Folder Icon
            </p>
            <div className="mt-2 grid grid-cols-4 gap-2">
              {FOLDER_ICON_OPTIONS.map((opt) => {
                const active = icon === opt.key;
                return (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => setIcon(opt.key)}
                    className={`flex flex-col items-center justify-center gap-1 rounded-xl border py-2.5 px-2 text-[11px] font-medium transition cursor-pointer ${
                      active
                        ? 'border-[#0B192C] dark:border-white bg-[#0B192C] dark:bg-white text-white dark:text-[#0B192C]'
                        : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/70'
                    }`}
                  >
                    <FolderIcon icon={opt.key} className="h-4 w-4" />
                    <span className="truncate max-w-full">{opt.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {error && (
            <p role="alert" className="text-xs font-medium text-rose-600 dark:text-rose-400">
              {error}
            </p>
          )}
        </div>

        <div className="mt-6 flex items-center justify-end gap-3">
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="rounded-xl border border-slate-200 dark:border-slate-700 px-4 py-2 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/70 transition cursor-pointer whitespace-nowrap"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className="rounded-xl bg-[#0B192C] dark:bg-white px-5 py-2 text-sm font-semibold text-white dark:text-[#0B192C] hover:opacity-90 transition cursor-pointer whitespace-nowrap disabled:opacity-50"
          >
            {saving ? 'Saving...' : folder ? 'Save Changes' : 'Create Folder'}
          </button>
        </div>
      </form>
    </div>
  );
};

interface DeleteFolderModalProps {
  open: boolean;
  folder: VaultFolder | null;
  documentCount: number;
  otherFolders: VaultFolder[];
  onConfirm: (params: {
    actionForDocuments: 'move' | 'trash';
    destinationFolderId?: string;
  }) => Promise<void>;
  onClose: () => void;
}

export const DeleteFolderModal: React.FC<DeleteFolderModalProps> = ({
  open,
  folder,
  documentCount,
  otherFolders,
  onConfirm,
  onClose,
}) => {
  const [strategy, setStrategy] = useState<'move' | 'trash'>('move');
  const [destinationId, setDestinationId] = useState<string>('');
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    if (open) {
      const otherDefault =
        otherFolders.find((f) => f.name.toLowerCase().includes('other')) ?? otherFolders[0];
      setDestinationId(otherDefault?.id ?? '');
      setStrategy(otherFolders.length > 0 ? 'move' : 'trash');
    }
  }, [open, otherFolders]);

  if (!open || !folder) return null;

  const handleConfirm = async () => {
    setDeleting(true);
    try {
      await onConfirm({
        actionForDocuments: strategy,
        destinationFolderId: strategy === 'move' ? destinationId : undefined,
      });
      onClose();
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Delete Folder Confirmation"
    >
      <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1A2B] p-6">
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-50 dark:bg-amber-950/50 text-amber-600 dark:text-amber-400">
              <AlertTriangle className="h-5 w-5" />
            </div>
            <div>
              <h3 className="font-display text-base font-bold text-[#0B192C] dark:text-white">
                Delete &ldquo;{folder.name}&rdquo;?
              </h3>
              <p className="mt-1 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                {documentCount === 0
                  ? 'This folder is empty and can be safely removed.'
                  : `This folder contains ${documentCount} ${
                      documentCount === 1 ? 'document' : 'documents'
                    }. Choose how to protect your files before removing the folder.`}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={deleting}
            aria-label="Close modal"
            className="rounded-lg p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {documentCount > 0 && (
          <div className="mt-5 space-y-3">
            {otherFolders.length > 0 && (
              <label className="flex items-start gap-3 rounded-xl border border-slate-200 dark:border-slate-700 p-3.5 cursor-pointer">
                <input
                  type="radio"
                  name="delete-folder-strategy"
                  checked={strategy === 'move'}
                  onChange={() => setStrategy('move')}
                  className="mt-1 accent-[#0B192C]"
                />
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold text-[#0B192C] dark:text-white">
                    Move files to another folder (Recommended)
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    All documents stay active and intact in your chosen folder.
                  </p>
                  {strategy === 'move' && (
                    <select
                      value={destinationId}
                      onChange={(e) => setDestinationId(e.target.value)}
                      className="mt-2.5 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#07101D] px-3 py-2 text-xs font-medium text-[#0B192C] dark:text-white focus:border-[#2563EB] focus:outline-none"
                    >
                      {otherFolders.map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.name}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              </label>
            )}

            <label className="flex items-start gap-3 rounded-xl border border-slate-200 dark:border-slate-700 p-3.5 cursor-pointer">
              <input
                type="radio"
                name="delete-folder-strategy"
                checked={strategy === 'trash'}
                onChange={() => setStrategy('trash')}
                className="mt-1 accent-[#0B192C]"
              />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-[#0B192C] dark:text-white">
                  Move files to Recycle Bin
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Files are soft-deleted and can still be restored later.
                </p>
              </div>
            </label>
          </div>
        )}

        <div className="mt-6 flex items-center justify-end gap-3">
          <button
            type="button"
            onClick={onClose}
            disabled={deleting}
            className="rounded-xl border border-slate-200 dark:border-slate-700 px-4 py-2 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/70 transition cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void handleConfirm()}
            disabled={deleting || (documentCount > 0 && strategy === 'move' && !destinationId)}
            className="rounded-xl bg-rose-600 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-700 transition cursor-pointer disabled:opacity-50"
          >
            {deleting ? 'Removing...' : 'Delete Folder'}
          </button>
        </div>
      </div>
    </div>
  );
};
