import React, { useMemo, useState } from 'react';
import {
  ArrowRight,
  FolderPlus,
  Search,
  Star,
  UploadCloud,
} from 'lucide-react';
import {
  formatBytes,
  STORAGE_QUOTA_BYTES,
  type StorageSummary,
  type UserProfile,
  type VaultDocument,
  type VaultFolder,
} from '../types/vault.ts';
import { DocumentRow } from './DocumentRow.tsx';
import { FolderIcon } from './FolderIcon.tsx';

interface DashboardViewProps {
  profile: UserProfile | null;
  folders: VaultFolder[];
  activeDocuments: VaultDocument[];
  totalStorageBytes: number;
  storageSummary: StorageSummary | null;
  loading: boolean;
  onOpenUpload: (folderId?: string) => void;
  onOpenCreateFolder: () => void;
  onSelectFolder: (folderId: string) => void;
  onNavigateAllDocuments: (initialSearch?: string) => void;
  onNavigateFolders: () => void;
  onNavigateFavorites: () => void;
  onPreview: (doc: VaultDocument) => void;
  onDownload: (doc: VaultDocument) => void;
  onToggleFavorite: (doc: VaultDocument) => void;
  onMove: (doc: VaultDocument) => void;
  onDelete: (doc: VaultDocument) => void;
}

const EMPTY_IMG = '/src/assets/images/empty_vault_state_1796291438152.jpg';

export const DashboardView: React.FC<DashboardViewProps> = ({
  profile,
  folders,
  activeDocuments,
  totalStorageBytes,
  storageSummary,
  loading,
  onOpenUpload,
  onOpenCreateFolder,
  onSelectFolder,
  onNavigateAllDocuments,
  onNavigateFolders,
  onNavigateFavorites,
  onPreview,
  onDownload,
  onToggleFavorite,
  onMove,
  onDelete,
}) => {
  const [quickSearch, setQuickSearch] = useState('');
  const [emptyImgFailed, setEmptyImgFailed] = useState(false);

  const folderMap = useMemo(() => new Map(folders.map((f) => [f.id, f.name])), [folders]);
  const docCountByFolder = useMemo(() => {
    const counts = new Map<string, number>();
    for (const d of activeDocuments) {
      counts.set(d.folderId, (counts.get(d.folderId) || 0) + 1);
    }
    return counts;
  }, [activeDocuments]);

  const effectiveQuota =
    storageSummary?.effectiveQuotaBytes ?? profile?.storageQuotaBytes ?? STORAGE_QUOTA_BYTES;
  const usedBytes = storageSummary
    ? Math.max(storageSummary.usedBytes, totalStorageBytes)
    : totalStorageBytes;
  const remainingBytes = Math.max(0, effectiveQuota - usedBytes);
  const rawPct = effectiveQuota > 0 ? (usedBytes / effectiveQuota) * 100 : 0;
  const pctLabel =
    usedBytes === 0
      ? '0%'
      : rawPct < 0.1
        ? '< 0.1%'
        : `${rawPct < 10 ? rawPct.toFixed(1) : Math.round(rawPct)}%`;
  const barPct = usedBytes === 0 ? 0 : Math.min(100, Math.max(rawPct, 1.5));

  const recentDocs = activeDocuments.slice(0, 6);
  const favoriteDocs = activeDocuments.filter((d) => d.isFavorite).slice(0, 4);
  const shortcutFolders = folders.slice(0, 8);

  const firstName = profile?.fullName?.split(' ')[0] || 'Welcome back';
  const initials = (profile?.fullName || 'RK')
    .split(' ')
    .map((part) => part[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  const handleQuickSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onNavigateAllDocuments(quickSearch.trim());
  };

  if (loading) {
    return (
      <div className="space-y-8 animate-pulse">
        <div className="h-24 rounded-2xl bg-slate-200/70 dark:bg-slate-800/60" />
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="h-28 rounded-2xl bg-slate-200/70 dark:bg-slate-800/60" />
          <div className="h-28 rounded-2xl bg-slate-200/70 dark:bg-slate-800/60" />
          <div className="h-28 rounded-2xl bg-slate-200/70 dark:bg-slate-800/60" />
        </div>
        <div className="h-64 rounded-2xl bg-slate-200/70 dark:bg-slate-800/60" />
      </div>
    );
  }

  return (
    <div className="space-y-8">
      {/* Welcome Header */}
      <section className="flex flex-col md:flex-row md:items-center justify-between gap-5">
        <div className="flex items-center gap-4 min-w-0">
          {profile?.avatarUrl ? (
            <img
              src={profile.avatarUrl}
              alt={profile.fullName}
              referrerPolicy="no-referrer"
              loading="lazy"
              decoding="async"
              className="h-12 w-12 rounded-2xl object-cover border border-slate-200 dark:border-slate-700 shrink-0"
            />
          ) : (
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-[#0B192C] dark:bg-white font-display text-sm font-bold text-white dark:text-[#0B192C]">
              {initials}
            </div>
          )}
          <div className="min-w-0">
            <h1 className="font-display text-2xl sm:text-3xl font-extrabold tracking-tight text-[#0B192C] dark:text-white truncate">
              Hello, {firstName}
            </h1>
            <p className="mt-0.5 text-sm text-slate-500 dark:text-slate-400">
              Your Documents. Your Privacy. Always Accessible.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={onOpenCreateFolder}
            className="inline-flex min-h-[42px] items-center gap-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1A2B] px-4 py-2 text-sm font-semibold text-[#0B192C] dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 transition cursor-pointer whitespace-nowrap"
          >
            <FolderPlus className="h-4 w-4" />
            <span>New Folder</span>
          </button>
          <button
            type="button"
            onClick={() => onOpenUpload()}
            className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-[#0B192C] dark:bg-white px-4 py-2 text-sm font-semibold text-white dark:text-[#0B192C] hover:opacity-90 transition cursor-pointer whitespace-nowrap"
          >
            <UploadCloud className="h-4 w-4" />
            <span>Quick Upload</span>
          </button>
        </div>
      </section>

      {/* Live Search Bar */}
      <form onSubmit={handleQuickSearchSubmit} className="relative">
        <Search className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 h-4.5 w-4.5 text-slate-400" />
        <input
          type="search"
          value={quickSearch}
          onChange={(e) => setQuickSearch(e.target.value)}
          placeholder="Search documents by name, filename, category, or description..."
          aria-label="Search documents"
          className="w-full rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1A2B] py-3.5 pl-11 pr-28 text-sm text-[#0B192C] dark:text-white placeholder:text-slate-400 focus:border-[#2563EB] focus:outline-none"
        />
        <button
          type="submit"
          className="absolute right-2 top-1/2 -translate-y-1/2 rounded-xl bg-slate-100 dark:bg-slate-800 px-3.5 py-1.5 text-xs font-semibold text-[#0B192C] dark:text-white hover:bg-slate-200 dark:hover:bg-slate-700 transition cursor-pointer"
        >
          Search
        </button>
      </form>

      {/* Real Database Metrics Row */}
      <section className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1A2B] p-5">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Total Documents
          </p>
          <p className="mt-2 font-mono text-3xl font-bold text-[#0B192C] dark:text-white tabular-nums">
            {activeDocuments.length}
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Active files in your vault
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1A2B] p-5">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Total Folders
          </p>
          <p className="mt-2 font-mono text-3xl font-bold text-[#0B192C] dark:text-white tabular-nums">
            {folders.length}
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Default &amp; custom categories
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1A2B] p-5">
          <div className="flex items-center justify-between gap-2 text-xs font-medium text-slate-500 dark:text-slate-400">
            <span>
              {storageSummary?.capacityLimited
                ? `${formatBytes(effectiveQuota)} Available Storage`
                : `${formatBytes(effectiveQuota)} Total Storage`}
            </span>
            <span className="font-mono tabular-nums">{pctLabel} used</span>
          </div>
          <p className="mt-2 font-mono text-3xl font-bold text-[#0B192C] dark:text-white tabular-nums">
            {formatBytes(usedBytes)}
          </p>
          <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
            <div
              className="h-full rounded-full bg-[#0B192C] dark:bg-blue-400 transition-all duration-300"
              style={{ width: `${barPct}%` }}
            />
          </div>
          <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
            {formatBytes(remainingBytes)} remaining
          </p>
        </div>
      </section>

      {/* Quick Category Shortcuts */}
      <section className="space-y-4">
        <div className="flex items-center justify-between gap-4">
          <h2 className="font-display text-lg font-bold text-[#0B192C] dark:text-white">
            Quick Categories
          </h2>
          <button
            type="button"
            onClick={onNavigateFolders}
            className="inline-flex items-center gap-1 text-xs font-semibold text-[#2563EB] dark:text-blue-400 hover:underline cursor-pointer whitespace-nowrap"
          >
            <span>All {folders.length} folders</span>
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {shortcutFolders.map((folder) => {
            const count = docCountByFolder.get(folder.id) || 0;
            return (
              <button
                key={folder.id}
                type="button"
                onClick={() => onSelectFolder(folder.id)}
                className="flex flex-col items-start gap-3 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1A2B] p-4 text-left hover:border-[#0B192C]/40 dark:hover:border-slate-600 transition cursor-pointer"
              >
                <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-slate-100 dark:bg-slate-800 text-[#0B192C] dark:text-slate-100">
                  <FolderIcon icon={folder.icon} className="h-4.5 w-4.5" />
                </div>
                <div className="w-full min-w-0">
                  <p className="truncate text-sm font-semibold text-[#0B192C] dark:text-white">
                    {folder.name}
                  </p>
                  <p className="mt-0.5 font-mono text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                    {count} {count === 1 ? 'file' : 'files'}
                  </p>
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Recent Documents & Favorites */}
      {activeDocuments.length === 0 ? (
        <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1A2B] overflow-hidden">
          <div className="grid grid-cols-1 md:grid-cols-12 items-center gap-6 p-6 sm:p-8">
            <div className="md:col-span-5">
              {!emptyImgFailed ? (
                <img
                  src={EMPTY_IMG}
                  alt="Organized navy blue personal document folder on a clean desk"
                  referrerPolicy="no-referrer"
                  loading="lazy"
                  decoding="async"
                  onError={() => setEmptyImgFailed(true)}
                  className="w-full aspect-[4/3] rounded-xl object-cover"
                />
              ) : (
                <div className="flex aspect-[4/3] w-full items-center justify-center rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-400">
                  <UploadCloud className="h-10 w-10" />
                </div>
              )}
            </div>
            <div className="md:col-span-7 space-y-3">
              <h2 className="font-display text-xl font-bold text-[#0B192C] dark:text-white">
                Your document vault is ready
              </h2>
              <p className="text-sm leading-relaxed text-slate-600 dark:text-slate-300 max-w-lg">
                All 13 essential personal categories are set up for you. Upload your first Aadhaar,
                PAN, Passport, marksheet, or certificate to preview, organize, and access it from
                any device.
              </p>
              <div className="pt-2">
                <button
                  type="button"
                  onClick={() => onOpenUpload()}
                  className="inline-flex items-center gap-2 rounded-xl bg-[#0B192C] dark:bg-white px-5 py-2.5 text-sm font-semibold text-white dark:text-[#0B192C] hover:opacity-90 transition cursor-pointer"
                >
                  <UploadCloud className="h-4 w-4" />
                  Upload Your First Document
                </button>
              </div>
            </div>
          </div>
        </section>
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          {/* Recent Documents */}
          <section className="xl:col-span-8 space-y-3">
            <div className="flex items-center justify-between gap-4">
              <h2 className="font-display text-lg font-bold text-[#0B192C] dark:text-white">
                Recent Documents
              </h2>
              <button
                type="button"
                onClick={() => onNavigateAllDocuments()}
                className="inline-flex items-center gap-1 text-xs font-semibold text-[#2563EB] dark:text-blue-400 hover:underline cursor-pointer whitespace-nowrap"
              >
                <span>View all</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="divide-y divide-slate-200 dark:divide-slate-800 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1A2B] overflow-hidden">
              {recentDocs.map((docItem) => (
                <DocumentRow
                  key={docItem.id}
                  docItem={docItem}
                  folderName={folderMap.get(docItem.folderId) || 'Vault'}
                  onPreview={onPreview}
                  onDownload={onDownload}
                  onToggleFavorite={onToggleFavorite}
                  onMove={onMove}
                  onDelete={onDelete}
                />
              ))}
            </div>
          </section>

          {/* Favorites Panel */}
          <section className="xl:col-span-4 space-y-3">
            <div className="flex items-center justify-between gap-4">
              <h2 className="font-display text-lg font-bold text-[#0B192C] dark:text-white">
                Favorites
              </h2>
              {favoriteDocs.length > 0 && (
                <button
                  type="button"
                  onClick={onNavigateFavorites}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-[#2563EB] dark:text-blue-400 hover:underline cursor-pointer whitespace-nowrap"
                >
                  <span>See all</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1A2B] overflow-hidden">
              {favoriteDocs.length === 0 ? (
                <div className="p-6 text-center">
                  <Star className="mx-auto h-6 w-6 text-slate-300 dark:text-slate-600" />
                  <p className="mt-2.5 text-sm font-semibold text-[#0B192C] dark:text-white">
                    No favorites yet
                  </p>
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                    Star frequently needed IDs like Aadhaar or Passport for instant access.
                  </p>
                </div>
              ) : (
                <div className="divide-y divide-slate-200 dark:divide-slate-800">
                  {favoriteDocs.map((docItem) => (
                    <button
                      key={docItem.id}
                      type="button"
                      onClick={() => onPreview(docItem)}
                      className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left hover:bg-slate-50 dark:hover:bg-slate-800/50 transition cursor-pointer"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-[#0B192C] dark:text-white">
                          {docItem.name}
                        </p>
                        <p className="mt-0.5 truncate text-xs text-slate-500 dark:text-slate-400">
                          {folderMap.get(docItem.folderId) || 'Vault'} ·{' '}
                          <span className="font-mono uppercase">{docItem.fileExtension}</span>
                        </p>
                      </div>
                      <Star className="h-4 w-4 shrink-0 fill-amber-400 text-amber-500" />
                    </button>
                  ))}
                </div>
              )}
            </div>
          </section>
        </div>
      )}
    </div>
  );
};
