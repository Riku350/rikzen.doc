import React, { useMemo, useState } from 'react';
import { FolderPlus, Pencil, Search, Trash2, UploadCloud } from 'lucide-react';
import { formatBytes, type VaultDocument, type VaultFolder } from '../types/vault.ts';
import { FolderIcon } from './FolderIcon.tsx';

interface FoldersViewProps {
  folders: VaultFolder[];
  activeDocuments: VaultDocument[];
  onSelectFolder: (folderId: string) => void;
  onCreateFolder: () => void;
  onEditFolder: (folder: VaultFolder) => void;
  onDeleteFolder: (folder: VaultFolder) => void;
  onUploadToFolder: (folderId: string) => void;
}

export const FoldersView: React.FC<FoldersViewProps> = ({
  folders,
  activeDocuments,
  onSelectFolder,
  onCreateFolder,
  onEditFolder,
  onDeleteFolder,
  onUploadToFolder,
}) => {
  const [filterText, setFilterText] = useState('');

  const statsByFolder = useMemo(() => {
    const map = new Map<string, { count: number; bytes: number }>();
    for (const docItem of activeDocuments) {
      const prev = map.get(docItem.folderId) || { count: 0, bytes: 0 };
      map.set(docItem.folderId, {
        count: prev.count + 1,
        bytes: prev.bytes + docItem.fileSize,
      });
    }
    return map;
  }, [activeDocuments]);

  const visibleFolders = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    if (!q) return folders;
    return folders.filter((f) => f.name.toLowerCase().includes(q));
  }, [folders, filterText]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-extrabold tracking-tight text-[#0B192C] dark:text-white">
            Document Folders
          </h1>
          <p className="mt-0.5 text-sm text-slate-500 dark:text-slate-400">
            {folders.length} organized categories · Create, rename, or customize icons anytime.
          </p>
        </div>

        <button
          type="button"
          onClick={onCreateFolder}
          className="inline-flex h-10 items-center justify-center gap-2 rounded-xl bg-[#0B192C] dark:bg-white px-4 text-xs font-semibold text-white dark:text-[#0B192C] hover:opacity-90 transition cursor-pointer whitespace-nowrap shrink-0"
        >
          <FolderPlus className="h-4 w-4" />
          Create Custom Folder
        </button>
      </div>

      {/* Quick Folder Filter */}
      <div className="relative max-w-md">
        <Search className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
        <input
          type="search"
          value={filterText}
          onChange={(e) => setFilterText(e.target.value)}
          placeholder="Filter folders by name..."
          aria-label="Filter folders"
          className="w-full rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1A2B] py-2.5 pl-10 pr-4 text-sm text-[#0B192C] dark:text-white placeholder:text-slate-400 focus:border-[#2563EB] focus:outline-none"
        />
      </div>

      {/* Folders Grid */}
      {visibleFolders.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1A2B] px-6 py-14 text-center">
          <p className="font-display text-base font-bold text-[#0B192C] dark:text-white">
            No folders match &ldquo;{filterText}&rdquo;
          </p>
          <button
            type="button"
            onClick={() => setFilterText('')}
            className="mt-3 text-xs font-semibold text-[#2563EB] dark:text-blue-400 hover:underline cursor-pointer"
          >
            Show all folders
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {visibleFolders.map((folder) => {
            const stat = statsByFolder.get(folder.id) || { count: 0, bytes: 0 };
            return (
              <div
                key={folder.id}
                className="group flex flex-col justify-between rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1A2B] p-5 hover:border-[#0B192C]/40 dark:hover:border-slate-600 transition"
              >
                <button
                  type="button"
                  onClick={() => onSelectFolder(folder.id)}
                  className="flex items-start gap-3.5 text-left cursor-pointer"
                >
                  <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-slate-100 dark:bg-slate-800 text-[#0B192C] dark:text-slate-100 group-hover:bg-[#0B192C] group-hover:text-white dark:group-hover:bg-white dark:group-hover:text-[#0B192C] transition-colors">
                    <FolderIcon icon={folder.icon} className="h-5 w-5" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <h2 className="truncate font-display text-base font-bold text-[#0B192C] dark:text-white">
                      {folder.name}
                    </h2>
                    <p className="mt-1 font-mono text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                      {stat.count} {stat.count === 1 ? 'document' : 'documents'} ·{' '}
                      {formatBytes(stat.bytes)}
                    </p>
                  </div>
                </button>

                <div className="mt-4 flex items-center justify-between border-t border-slate-100 dark:border-slate-800/80 pt-3">
                  <button
                    type="button"
                    onClick={() => onUploadToFolder(folder.id)}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#2563EB] dark:text-blue-400 hover:underline cursor-pointer"
                  >
                    <UploadCloud className="h-3.5 w-3.5" />
                    Upload here
                  </button>

                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => onEditFolder(folder)}
                      aria-label={`Edit ${folder.name}`}
                      title="Rename or change icon"
                      className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:text-[#0B192C] dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition cursor-pointer"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteFolder(folder)}
                      aria-label={`Delete ${folder.name}`}
                      title="Delete folder"
                      className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
