import React, { useEffect, useMemo, useState } from 'react';
import {
  Archive,
  ArrowLeft,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  FolderInput,
  Pencil,
  Search,
  Square,
  Star,
  Trash2,
  UploadCloud,
} from 'lucide-react';
import {
  formatBytes,
  isImageExtension,
  isPdfExtension,
  isVideoExtension,
  isWordExtension,
  resolveDocumentExtension,
  type VaultDocument,
  type VaultFolder,
} from '../types/vault.ts';
import { DocumentRow } from './DocumentRow.tsx';
import { FolderIcon } from './FolderIcon.tsx';

type FileTypeFilter = 'all' | 'pdf' | 'image' | 'word' | 'video';
type DateFilter = 'all' | '7d' | '30d' | '1y';
type SortOption = 'newest' | 'oldest' | 'name' | 'size';

interface DocumentsViewProps {
  mode: 'all' | 'favorites' | 'folder';
  activeFolder?: VaultFolder | null;
  folders: VaultFolder[];
  documents: VaultDocument[];
  initialSearch?: string;
  onBackToFolders?: () => void;
  onEditFolder?: (folder: VaultFolder) => void;
  onDeleteFolder?: (folder: VaultFolder) => void;
  onOpenUpload: (folderId?: string) => void;
  onPreview: (doc: VaultDocument) => void;
  onDownload: (doc: VaultDocument) => void;
  onToggleFavorite: (doc: VaultDocument) => void;
  onMoveSingle: (doc: VaultDocument) => void;
  onDeleteSingle: (doc: VaultDocument) => void;
  onBulkMove: (docs: VaultDocument[]) => void;
  onBulkDelete: (docs: VaultDocument[]) => Promise<void>;
  onBulkZip: (docs: VaultDocument[]) => Promise<void>;
}

const PAGE_SIZE = 12;

export const DocumentsView: React.FC<DocumentsViewProps> = ({
  mode,
  activeFolder,
  folders,
  documents,
  initialSearch = '',
  onBackToFolders,
  onEditFolder,
  onDeleteFolder,
  onOpenUpload,
  onPreview,
  onDownload,
  onToggleFavorite,
  onMoveSingle,
  onDeleteSingle,
  onBulkMove,
  onBulkDelete,
  onBulkZip,
}) => {
  const [searchQuery, setSearchQuery] = useState(initialSearch);
  const [typeFilter, setTypeFilter] = useState<FileTypeFilter>('all');
  const [dateFilter, setDateFilter] = useState<DateFilter>('all');
  const [folderFilter, setFolderFilter] = useState<string>('all');
  const [onlyFavorites, setOnlyFavorites] = useState(false);
  const [sortBy, setSortBy] = useState<SortOption>('newest');
  const [page, setPage] = useState(1);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);

  useEffect(() => {
    setSearchQuery(initialSearch);
  }, [initialSearch]);

  useEffect(() => {
    setPage(1);
    setSelectedIds(new Set());
  }, [mode, activeFolder?.id, searchQuery, typeFilter, dateFilter, folderFilter, onlyFavorites, sortBy]);

  const folderMap = useMemo(() => new Map(folders.map((f) => [f.id, f.name])), [folders]);

  const filteredDocs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const now = Date.now();

    return documents
      .filter((docItem) => {
        if (mode === 'favorites' && !docItem.isFavorite) return false;
        if (mode === 'folder' && activeFolder && docItem.folderId !== activeFolder.id) return false;
        if (mode === 'all' && folderFilter !== 'all' && docItem.folderId !== folderFilter) {
          return false;
        }
        if (mode !== 'favorites' && onlyFavorites && !docItem.isFavorite) return false;

        const trueExt = resolveDocumentExtension(docItem);
        if (typeFilter === 'pdf' && !isPdfExtension(trueExt)) return false;
        if (typeFilter === 'image' && !isImageExtension(trueExt)) return false;
        if (typeFilter === 'word' && !isWordExtension(trueExt)) return false;
        if (typeFilter === 'video' && !isVideoExtension(trueExt)) return false;

        if (dateFilter !== 'all' && docItem.createdAt) {
          const ageMs = now - docItem.createdAt.toMillis();
          const dayMs = 86_400_000;
          if (dateFilter === '7d' && ageMs > 7 * dayMs) return false;
          if (dateFilter === '30d' && ageMs > 30 * dayMs) return false;
          if (dateFilter === '1y' && ageMs > 365 * dayMs) return false;
        }

        if (q) {
          const folderName = (folderMap.get(docItem.folderId) || '').toLowerCase();
          const haystack = `${docItem.name} ${docItem.originalFilename} ${folderName} ${docItem.description} ${docItem.fileExtension}`.toLowerCase();
          if (!haystack.includes(q)) return false;
        }

        return true;
      })
      .sort((a, b) => {
        if (sortBy === 'name') return a.name.localeCompare(b.name);
        if (sortBy === 'size') return b.fileSize - a.fileSize;
        const tA = a.createdAt?.toMillis() ?? 0;
        const tB = b.createdAt?.toMillis() ?? 0;
        return sortBy === 'oldest' ? tA - tB : tB - tA;
      });
  }, [
    documents,
    mode,
    activeFolder,
    folderFilter,
    onlyFavorites,
    typeFilter,
    dateFilter,
    searchQuery,
    folderMap,
    sortBy,
  ]);

  const totalPages = Math.max(1, Math.ceil(filteredDocs.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const paginatedDocs = filteredDocs.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  const selectedDocs = useMemo(
    () => filteredDocs.filter((d) => selectedIds.has(d.id)),
    [filteredDocs, selectedIds]
  );

  const allOnPageSelected =
    paginatedDocs.length > 0 && paginatedDocs.every((d) => selectedIds.has(d.id));

  const toggleSelectOne = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectPage = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allOnPageSelected) {
        paginatedDocs.forEach((d) => next.delete(d.id));
      } else {
        paginatedDocs.forEach((d) => next.add(d.id));
      }
      return next;
    });
  };

  const handleBulkZipAction = async () => {
    if (selectedDocs.length === 0) return;
    setBulkBusy(true);
    try {
      await onBulkZip(selectedDocs);
    } finally {
      setBulkBusy(false);
    }
  };

  const handleBulkDeleteAction = async () => {
    if (selectedDocs.length === 0) return;
    setBulkBusy(true);
    try {
      await onBulkDelete(selectedDocs);
      setSelectedIds(new Set());
    } finally {
      setBulkBusy(false);
    }
  };

  const totalFilteredSize = filteredDocs.reduce((sum, d) => sum + d.fileSize, 0);

  return (
    <div className="space-y-6">
      {/* View Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="min-w-0">
          {mode === 'folder' && activeFolder && onBackToFolders && (
            <button
              type="button"
              onClick={onBackToFolders}
              className="mb-2 inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 dark:text-slate-400 hover:text-[#0B192C] dark:hover:text-white cursor-pointer"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Back to Folders
            </button>
          )}

          <div className="flex items-center gap-3">
            {mode === 'folder' && activeFolder && (
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#0B192C] dark:bg-white text-white dark:text-[#0B192C]">
                <FolderIcon icon={activeFolder.icon} className="h-5 w-5" />
              </div>
            )}
            <div className="min-w-0">
              <h1 className="truncate font-display text-2xl font-extrabold tracking-tight text-[#0B192C] dark:text-white">
                {mode === 'folder' && activeFolder
                  ? activeFolder.name
                  : mode === 'favorites'
                    ? 'Favorites'
                    : 'All Documents'}
              </h1>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                {filteredDocs.length} {filteredDocs.length === 1 ? 'document' : 'documents'} ·{' '}
                {formatBytes(totalFilteredSize)}
              </p>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {mode === 'folder' && activeFolder && onEditFolder && onDeleteFolder && (
            <>
              <button
                type="button"
                onClick={() => onEditFolder(activeFolder)}
                className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1A2B] px-3.5 text-xs font-semibold text-[#0B192C] dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 transition cursor-pointer whitespace-nowrap"
              >
                <Pencil className="h-3.5 w-3.5" />
                Edit Folder
              </button>
              <button
                type="button"
                onClick={() => onDeleteFolder(activeFolder)}
                className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-rose-200 dark:border-rose-900/60 bg-white dark:bg-[#0E1A2B] px-3.5 text-xs font-semibold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition cursor-pointer whitespace-nowrap"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Delete Folder
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => onOpenUpload(mode === 'folder' ? activeFolder?.id : undefined)}
            className="inline-flex h-10 items-center gap-2 rounded-xl bg-[#0B192C] dark:bg-white px-4 text-xs font-semibold text-white dark:text-[#0B192C] hover:opacity-90 transition cursor-pointer whitespace-nowrap"
          >
            <UploadCloud className="h-4 w-4" />
            Upload
          </button>
        </div>
      </div>

      {/* Search and Filter Controls */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1A2B] p-4 space-y-3">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={
              mode === 'folder' && activeFolder
                ? `Search inside ${activeFolder.name}...`
                : 'Search by document name, file name, category, or description...'
            }
            aria-label="Filter documents by keyword"
            className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/60 dark:bg-[#07101D] py-2.5 pl-10 pr-4 text-sm text-[#0B192C] dark:text-white placeholder:text-slate-400 focus:border-[#2563EB] focus:bg-white dark:focus:bg-[#07101D] focus:outline-none"
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Segmented File Type Filter */}
          <div className="inline-flex max-w-full overflow-x-auto items-center gap-1 rounded-xl bg-slate-100 dark:bg-[#07101D] p-1">
            {(
              [
                { id: 'all', label: 'All Types' },
                { id: 'pdf', label: 'PDF' },
                { id: 'image', label: 'Images' },
                { id: 'word', label: 'Word' },
                { id: 'video', label: 'Videos' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setTypeFilter(tab.id)}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition cursor-pointer whitespace-nowrap ${
                  typeFilter === tab.id
                    ? 'bg-white dark:bg-[#13233A] text-[#0B192C] dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-[#0B192C] dark:hover:text-white'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {mode === 'all' && (
              <select
                value={folderFilter}
                onChange={(e) => setFolderFilter(e.target.value)}
                aria-label="Filter by folder"
                className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#07101D] px-3 py-1.5 text-xs font-medium text-[#0B192C] dark:text-slate-200 focus:border-[#2563EB] focus:outline-none"
              >
                <option value="all">All Folders</option>
                {folders.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </select>
            )}

            <select
              value={dateFilter}
              onChange={(e) => setDateFilter(e.target.value as DateFilter)}
              aria-label="Filter by upload date"
              className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#07101D] px-3 py-1.5 text-xs font-medium text-[#0B192C] dark:text-slate-200 focus:border-[#2563EB] focus:outline-none"
            >
              <option value="all">Any Date</option>
              <option value="7d">Last 7 Days</option>
              <option value="30d">Last 30 Days</option>
              <option value="1y">Past Year</option>
            </select>

            {mode !== 'favorites' && (
              <button
                type="button"
                onClick={() => setOnlyFavorites((v) => !v)}
                className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition cursor-pointer whitespace-nowrap ${
                  onlyFavorites
                    ? 'border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300'
                    : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-[#07101D] text-slate-600 dark:text-slate-300 hover:text-[#0B192C] dark:hover:text-white'
                }`}
              >
                <Star className={`h-3.5 w-3.5 ${onlyFavorites ? 'fill-amber-400 text-amber-500' : ''}`} />
                Favorites
              </button>
            )}

            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortOption)}
              aria-label="Sort documents"
              className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#07101D] px-3 py-1.5 text-xs font-medium text-[#0B192C] dark:text-slate-200 focus:border-[#2563EB] focus:outline-none"
            >
              <option value="newest">Newest First</option>
              <option value="oldest">Oldest First</option>
              <option value="name">Name (A–Z)</option>
              <option value="size">Largest First</option>
            </select>
          </div>
        </div>
      </div>

      {/* Bulk Action Bar */}
      {selectedDocs.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#0B192C] dark:border-slate-600 bg-[#0B192C] dark:bg-[#13233A] px-4 py-3 text-white">
          <div className="flex items-center gap-3 text-xs font-semibold">
            <span className="font-mono tabular-nums">{selectedDocs.length} selected</span>
            <button
              type="button"
              onClick={() => setSelectedIds(new Set())}
              className="text-slate-300 hover:text-white underline cursor-pointer"
            >
              Clear
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={bulkBusy}
              onClick={() => void handleBulkZipAction()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-white/15 hover:bg-white/25 px-3 py-1.5 text-xs font-semibold text-white transition cursor-pointer whitespace-nowrap disabled:opacity-50"
            >
              <Archive className="h-3.5 w-3.5" />
              Download ZIP
            </button>
            <button
              type="button"
              disabled={bulkBusy}
              onClick={() => onBulkMove(selectedDocs)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-white/15 hover:bg-white/25 px-3 py-1.5 text-xs font-semibold text-white transition cursor-pointer whitespace-nowrap disabled:opacity-50"
            >
              <FolderInput className="h-3.5 w-3.5" />
              Move
            </button>
            <button
              type="button"
              disabled={bulkBusy}
              onClick={() => void handleBulkDeleteAction()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 hover:bg-rose-700 px-3 py-1.5 text-xs font-semibold text-white transition cursor-pointer whitespace-nowrap disabled:opacity-50"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Delete
            </button>
          </div>
        </div>
      )}

      {/* Document List */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1A2B] overflow-hidden">
        {paginatedDocs.length > 0 && (
          <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 px-4 py-2.5 bg-slate-50/70 dark:bg-[#0B1524]">
            <button
              type="button"
              onClick={toggleSelectPage}
              className="inline-flex items-center gap-2 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:text-[#0B192C] dark:hover:text-white cursor-pointer"
            >
              {allOnPageSelected ? (
                <CheckSquare className="h-4 w-4 text-[#2563EB] dark:text-blue-400" />
              ) : (
                <Square className="h-4 w-4 text-slate-400" />
              )}
              <span>{allOnPageSelected ? 'Deselect page' : 'Select all on page'}</span>
            </button>
            <span className="font-mono text-xs text-slate-500 dark:text-slate-400 tabular-nums">
              Page {safePage} of {totalPages}
            </span>
          </div>
        )}

        {paginatedDocs.length === 0 ? (
          <div className="px-6 py-16 text-center">
            <p className="font-display text-base font-bold text-[#0B192C] dark:text-white">
              {searchQuery || typeFilter !== 'all' || dateFilter !== 'all' || folderFilter !== 'all' || onlyFavorites
                ? 'No matching documents found'
                : mode === 'favorites'
                  ? 'No favorite documents yet'
                  : 'No documents in this folder yet'}
            </p>
            <p className="mt-1.5 text-sm text-slate-500 dark:text-slate-400">
              {searchQuery || typeFilter !== 'all' || dateFilter !== 'all' || folderFilter !== 'all' || onlyFavorites
                ? 'Try clearing one of your active filters or search terms.'
                : 'Upload PDFs, scanned images, or Word documents to keep them organized here.'}
            </p>
            <div className="mt-5 flex items-center justify-center gap-3">
              {(searchQuery || typeFilter !== 'all' || dateFilter !== 'all' || folderFilter !== 'all' || onlyFavorites) && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setTypeFilter('all');
                    setDateFilter('all');
                    setFolderFilter('all');
                    setOnlyFavorites(false);
                  }}
                  className="rounded-xl border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold text-[#0B192C] dark:text-white hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                >
                  Reset Filters
                </button>
              )}
              <button
                type="button"
                onClick={() => onOpenUpload(mode === 'folder' ? activeFolder?.id : undefined)}
                className="inline-flex items-center gap-2 rounded-xl bg-[#0B192C] dark:bg-white px-4 py-2 text-xs font-semibold text-white dark:text-[#0B192C] hover:opacity-90 cursor-pointer"
              >
                <UploadCloud className="h-4 w-4" />
                Upload Documents
              </button>
            </div>
          </div>
        ) : (
          <div className="divide-y divide-slate-200 dark:divide-slate-800">
            {paginatedDocs.map((docItem) => (
              <DocumentRow
                key={docItem.id}
                docItem={docItem}
                folderName={folderMap.get(docItem.folderId) || 'Vault'}
                selectable
                selected={selectedIds.has(docItem.id)}
                onToggleSelect={toggleSelectOne}
                onPreview={onPreview}
                onDownload={onDownload}
                onToggleFavorite={onToggleFavorite}
                onMove={onMoveSingle}
                onDelete={onDeleteSingle}
              />
            ))}
          </div>
        )}
      </div>

      {/* Pagination Bar */}
      {totalPages > 1 && (
        <div className="flex items-center justify-between gap-4">
          <p className="font-mono text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            Showing {(safePage - 1) * PAGE_SIZE + 1}–
            {Math.min(safePage * PAGE_SIZE, filteredDocs.length)} of {filteredDocs.length}
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={safePage <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="inline-flex h-9 items-center gap-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1A2B] px-3 text-xs font-semibold text-[#0B192C] dark:text-white hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
            >
              <ChevronLeft className="h-4 w-4" />
              Previous
            </button>
            <button
              type="button"
              disabled={safePage >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="inline-flex h-9 items-center gap-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1A2B] px-3 text-xs font-semibold text-[#0B192C] dark:text-white hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
            >
              Next
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
