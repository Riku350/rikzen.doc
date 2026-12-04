import React, { useEffect, useState } from 'react';
import { FolderInput, X } from 'lucide-react';
import type { VaultFolder } from '../types/vault.ts';
import { FolderIcon } from './FolderIcon.tsx';

interface MoveModalProps {
  open: boolean;
  itemCount: number;
  currentFolderId?: string;
  folders: VaultFolder[];
  onMove: (targetFolderId: string) => Promise<void>;
  onClose: () => void;
}

export const MoveModal: React.FC<MoveModalProps> = ({
  open,
  itemCount,
  currentFolderId,
  folders,
  onMove,
  onClose,
}) => {
  const [selectedId, setSelectedId] = useState<string>('');
  const [moving, setMoving] = useState(false);

  useEffect(() => {
    if (open) {
      const candidate = folders.find((f) => f.id !== currentFolderId) ?? folders[0];
      setSelectedId(candidate?.id ?? '');
    }
  }, [open, currentFolderId, folders]);

  if (!open) return null;

  const handleConfirm = async () => {
    if (!selectedId) return;
    setMoving(true);
    try {
      await onMove(selectedId);
      onClose();
    } finally {
      setMoving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Move documents to folder"
    >
      <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1A2B] p-6">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <FolderInput className="h-5 w-5 text-[#0B192C] dark:text-white" />
            <h2 className="font-display text-base font-bold text-[#0B192C] dark:text-white">
              Move {itemCount} {itemCount === 1 ? 'Document' : 'Documents'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={moving}
            aria-label="Close move modal"
            className="rounded-lg p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">
          Select the destination folder in your vault.
        </p>

        <div className="mt-4 max-h-72 overflow-y-auto space-y-1.5 pr-1">
          {folders.map((folder) => {
            const isSelected = selectedId === folder.id;
            const isCurrent = currentFolderId === folder.id;
            return (
              <button
                key={folder.id}
                type="button"
                disabled={isCurrent}
                onClick={() => setSelectedId(folder.id)}
                className={`flex w-full items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-left text-sm transition cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                  isSelected
                    ? 'border-[#0B192C] dark:border-white bg-[#0B192C] dark:bg-white text-white dark:text-[#0B192C] font-semibold'
                    : 'border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/70'
                }`}
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <FolderIcon icon={folder.icon} className="h-4 w-4 shrink-0" />
                  <span className="truncate">{folder.name}</span>
                </span>
                {isCurrent && <span className="text-[11px] opacity-75 shrink-0">Current</span>}
              </button>
            );
          })}
        </div>

        <div className="mt-6 flex items-center justify-end gap-3">
          <button
            type="button"
            onClick={onClose}
            disabled={moving}
            className="rounded-xl border border-slate-200 dark:border-slate-700 px-4 py-2 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/70 transition cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void handleConfirm()}
            disabled={moving || !selectedId || selectedId === currentFolderId}
            className="rounded-xl bg-[#0B192C] dark:bg-white px-5 py-2 text-sm font-semibold text-white dark:text-[#0B192C] hover:opacity-90 transition cursor-pointer disabled:opacity-50"
          >
            {moving ? 'Moving...' : 'Move Here'}
          </button>
        </div>
      </div>
    </div>
  );
};
