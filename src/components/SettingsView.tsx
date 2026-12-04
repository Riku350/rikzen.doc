import React, { useState } from 'react';
import {
  LogOut,
  Monitor,
  Moon,
  ShieldCheck,
  Smartphone,
  Sun,
  Trash2,
} from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall.ts';
import {
  formatBytes,
  formatTimestamp,
  STORAGE_QUOTA_BYTES,
  type StorageSummary,
  type ThemePreference,
  type UserProfile,
  type VaultDocument,
} from '../types/vault.ts';
import { ConfirmModal } from './ConfirmModal.tsx';
import { PWAInstallButton } from './PWAInstallButton.tsx';

interface SettingsViewProps {
  profile: UserProfile | null;
  activeDocuments: VaultDocument[];
  deletedDocuments: VaultDocument[];
  storageSummary: StorageSummary | null;
  theme: ThemePreference;
  onChangeTheme: (theme: ThemePreference) => Promise<void>;
  onLogout: () => Promise<void>;
  onDeleteAccount: () => Promise<void>;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  profile,
  activeDocuments,
  deletedDocuments,
  storageSummary,
  theme,
  onChangeTheme,
  onLogout,
  onDeleteAccount,
}) => {
  const { isInstalled } = usePWAInstall();
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [deletingAccount, setDeletingAccount] = useState(false);

  const activeBytes = activeDocuments.reduce((sum, d) => sum + d.fileSize, 0);
  const binBytes = deletedDocuments.reduce((sum, d) => sum + d.fileSize, 0);
  const firestoreTotalBytes = activeBytes + binBytes;
  const totalBytes = storageSummary
    ? Math.max(storageSummary.usedBytes, firestoreTotalBytes)
    : firestoreTotalBytes;
  const quota =
    storageSummary?.effectiveQuotaBytes ?? profile?.storageQuotaBytes ?? STORAGE_QUOTA_BYTES;
  const remainingBytes = Math.max(0, quota - totalBytes);
  const rawPct = quota > 0 ? (totalBytes / quota) * 100 : 0;
  const pctLabel =
    totalBytes === 0
      ? '0%'
      : rawPct < 0.1
        ? '< 0.1%'
        : `${rawPct < 10 ? rawPct.toFixed(1) : Math.round(rawPct)}%`;
  const barPct = totalBytes === 0 ? 0 : Math.min(100, Math.max(rawPct, 1.5));

  const initials = (profile?.fullName || 'RK')
    .split(' ')
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  const handleConfirmDeleteAccount = async () => {
    setDeletingAccount(true);
    try {
      await onDeleteAccount();
      setConfirmDeleteOpen(false);
    } finally {
      setDeletingAccount(false);
    }
  };

  return (
    <div className="space-y-6 max-w-4xl">
      <div>
        <h1 className="font-display text-2xl font-extrabold tracking-tight text-[#0B192C] dark:text-white">
          Profile &amp; Settings
        </h1>
        <p className="mt-0.5 text-sm text-slate-500 dark:text-slate-400">
          Manage your Google account session, appearance, private storage, and app installation.
        </p>
      </div>

      {/* Profile Overview */}
      <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1A2B] p-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-5">
          <div className="flex items-center gap-4 min-w-0">
            {profile?.avatarUrl ? (
              <img
                src={profile.avatarUrl}
                alt={profile.fullName}
                referrerPolicy="no-referrer"
                loading="lazy"
                decoding="async"
                className="h-16 w-16 rounded-2xl object-cover border border-slate-200 dark:border-slate-700 shrink-0"
              />
            ) : (
              <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-2xl bg-[#0B192C] dark:bg-white font-display text-lg font-bold text-white dark:text-[#0B192C]">
                {initials}
              </div>
            )}
            <div className="min-w-0">
              <h2 className="truncate font-display text-lg font-bold text-[#0B192C] dark:text-white">
                {profile?.fullName || 'RIKZEN Member'}
              </h2>
              <p className="truncate text-sm text-slate-600 dark:text-slate-300">
                {profile?.email}
              </p>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Account created {formatTimestamp(profile?.createdAt)} · Google Sign-In
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => void onLogout()}
            className="inline-flex h-10 items-center justify-center gap-2 rounded-xl border border-slate-200 dark:border-slate-700 px-4 text-xs font-semibold text-[#0B192C] dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 transition cursor-pointer whitespace-nowrap shrink-0"
          >
            <LogOut className="h-4 w-4" />
            Sign Out
          </button>
        </div>
      </section>

      {/* Storage Breakdown */}
      <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1A2B] p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-display text-base font-bold text-[#0B192C] dark:text-white">
              Storage Information
            </h2>
            {storageSummary?.capacityLimited && (
              <p className="mt-0.5 text-xs text-amber-600 dark:text-amber-400">
                Adjusted to actual verified server capacity ({formatBytes(quota)}).
              </p>
            )}
          </div>
          <span className="font-mono text-xs font-semibold text-[#0B192C] dark:text-white tabular-nums">
            {formatBytes(totalBytes)} / {formatBytes(quota)} ({pctLabel})
          </span>
        </div>

        <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
          <div
            className="h-full rounded-full bg-[#0B192C] dark:bg-blue-400 transition-all duration-300"
            style={{ width: `${barPct}%` }}
          />
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 pt-2 border-t border-slate-100 dark:border-slate-800/80 text-xs">
          <div>
            <p className="text-slate-500 dark:text-slate-400">Total Storage</p>
            <p className="mt-1 font-mono text-sm font-bold text-[#0B192C] dark:text-white tabular-nums">
              {formatBytes(quota)}
            </p>
          </div>
          <div>
            <p className="text-slate-500 dark:text-slate-400">Active Documents</p>
            <p className="mt-1 font-mono text-sm font-bold text-[#0B192C] dark:text-white tabular-nums">
              {activeDocuments.length} · {formatBytes(activeBytes)}
            </p>
          </div>
          <div>
            <p className="text-slate-500 dark:text-slate-400">Recycle Bin</p>
            <p className="mt-1 font-mono text-sm font-bold text-[#0B192C] dark:text-white tabular-nums">
              {deletedDocuments.length} · {formatBytes(binBytes)}
            </p>
          </div>
          <div>
            <p className="text-slate-500 dark:text-slate-400">Remaining</p>
            <p className="mt-1 font-mono text-sm font-bold text-[#0B192C] dark:text-white tabular-nums">
              {formatBytes(remainingBytes)}
            </p>
          </div>
        </div>
      </section>

      {/* Theme Selection */}
      <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1A2B] p-6 space-y-4">
        <div>
          <h2 className="font-display text-base font-bold text-[#0B192C] dark:text-white">
            Appearance
          </h2>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            Choose between crisp light mode, dark navy mode, or your device preference.
          </p>
        </div>

        <div className="grid grid-cols-3 gap-3 max-w-md">
          {(
            [
              { id: 'light', label: 'Light', icon: Sun },
              { id: 'dark', label: 'Dark Navy', icon: Moon },
              { id: 'system', label: 'System', icon: Monitor },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = theme === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => void onChangeTheme(item.id)}
                className={`flex flex-col items-center justify-center gap-2 rounded-xl border py-3.5 px-3 text-xs font-semibold transition cursor-pointer ${
                  active
                    ? 'border-[#0B192C] dark:border-white bg-[#0B192C] dark:bg-white text-white dark:text-[#0B192C]'
                    : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/70'
                }`}
              >
                <Icon className="h-4 w-4" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      </section>

      {/* PWA Installation & Privacy */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1A2B] p-6 space-y-3">
          <div className="flex items-center gap-2.5">
            <Smartphone className="h-4.5 w-4.5 text-[#0B192C] dark:text-white" />
            <h2 className="font-display text-base font-bold text-[#0B192C] dark:text-white">
              App Installation (PWA)
            </h2>
          </div>
          <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">
            {isInstalled
              ? 'RIKZEN DOCUMENT is installed in standalone app mode on this device.'
              : 'Install RIKZEN DOCUMENT on your phone or desktop for full-screen standalone access. Private documents are never stored in browser service-worker caches.'}
          </p>
          <div className="pt-1">
            <PWAInstallButton />
          </div>
        </section>

        <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1A2B] p-6 space-y-3">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="h-4.5 w-4.5 text-[#0B192C] dark:text-white" />
            <h2 className="font-display text-base font-bold text-[#0B192C] dark:text-white">
              Privacy &amp; Access Controls
            </h2>
          </div>
          <ul className="space-y-1.5 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
            <li>· Files are stored privately in user-scoped paths, never in public buckets.</li>
            <li>· Every API request verifies your signed-in Google authentication token.</li>
            <li>· Document previews and share links expire automatically using signed tokens.</li>
            <li>· Sensitive file binaries are excluded from browser service-worker caches.</li>
          </ul>
        </section>
      </div>

      {/* Danger Zone: Delete Account */}
      <section className="rounded-2xl border border-rose-200 dark:border-rose-900/60 bg-white dark:bg-[#0E1A2B] p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-base font-bold text-rose-700 dark:text-rose-400">
            Delete Account &amp; Erase Vault
          </h2>
          <p className="mt-1 text-xs leading-relaxed text-slate-600 dark:text-slate-300 max-w-xl">
            Permanently remove your profile, all folders, all document metadata, and every stored
            file in your private vault. This action cannot be undone.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setConfirmDeleteOpen(true)}
          className="inline-flex h-10 items-center justify-center gap-2 rounded-xl bg-rose-600 px-4 text-xs font-semibold text-white hover:bg-rose-700 transition cursor-pointer whitespace-nowrap shrink-0"
        >
          <Trash2 className="h-4 w-4" />
          Delete Account
        </button>
      </section>

      <ConfirmModal
        open={confirmDeleteOpen}
        title="Permanently delete your RIKZEN DOCUMENT vault?"
        description="This will immediately delete all stored documents, folders, and your profile data. You will be signed out and this cannot be undone."
        confirmLabel="Erase Everything"
        danger
        requireTypedText="DELETE"
        loading={deletingAccount}
        onConfirm={handleConfirmDeleteAccount}
        onClose={() => setConfirmDeleteOpen(false)}
      />
    </div>
  );
};
