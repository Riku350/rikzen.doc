import React, { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import {
  Download,
  FileText,
  FolderOpen,
  LayoutDashboard,
  LogOut,
  Moon,
  Plus,
  RefreshCw,
  Settings,
  Star,
  Sun,
  Trash2,
  UploadCloud,
  X,
} from 'lucide-react';
import { DashboardView } from './components/DashboardView.tsx';
import { DocumentsView } from './components/DocumentsView.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { DeleteFolderModal, FolderEditorModal } from './components/FolderModal.tsx';
import { FoldersView } from './components/FoldersView.tsx';
import { IntroScreen } from './components/IntroScreen.tsx';
import { MoveModal } from './components/MoveModal.tsx';
import { OfflineIndicator, PWAInstallButton } from './components/PWAInstallButton.tsx';
import { zipSync } from 'fflate';
import { ToastProvider, useToast } from './components/Toast.tsx';
import { downloadBulkZip, downloadOriginalDocument, fetchStorageSummary } from './lib/api.ts';
import {
  clearBinaryCache,
  loadDocumentBinary,
  MAX_CLOUD_PERSISTED_FILE_BYTES,
  MissingVaultFileError,
  triggerBlobDownload,
} from './lib/cloudFileStore.ts';
import { auth, googleAuthProvider } from './lib/firebase.ts';
import {
  createCustomFolder,
  deleteEntireUserAccount,
  deleteFolderSafely,
  ensureProfileAndDefaultFolders,
  moveDocumentsToFolder,
  permanentlyDeleteDocuments,
  repairMismatchedDocumentMetadata,
  restoreDocumentFromBin,
  softDeleteDocuments,
  subscribeDocuments,
  subscribeFolders,
  subscribeProfile,
  syncProfileStorageUsed,
  toggleDocumentFavorite,
  updateDocumentMeta,
  updateFolderDetails,
  updateProfileTheme,
} from './lib/vaultService.ts';
import {
  buildPreservedDownloadFilename,
  formatBytes,
  isImageExtension,
  isPdfExtension,
  resolveDocumentExtension,
  STORAGE_QUOTA_BYTES,
  type AppSection,
  type FolderIconKey,
  type StorageSummary,
  type ThemePreference,
  type UserProfile,
  type VaultDocument,
  type VaultFolder,
} from './types/vault.ts';

const UploadModal = lazy(() =>
  import('./components/UploadModal.tsx').then((m) => ({ default: m.UploadModal }))
);
const PreviewModal = lazy(() =>
  import('./components/PreviewModal.tsx').then((m) => ({ default: m.PreviewModal }))
);
const DownloadOptionsModal = lazy(() =>
  import('./components/DownloadOptionsModal.tsx').then((m) => ({
    default: m.DownloadOptionsModal,
  }))
);
const RecycleBinView = lazy(() =>
  import('./components/RecycleBinView.tsx').then((m) => ({ default: m.RecycleBinView }))
);
const SettingsView = lazy(() =>
  import('./components/SettingsView.tsx').then((m) => ({ default: m.SettingsView }))
);

function VaultAppInner() {
  const { notify } = useToast();

  // Auth & loading state
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  // Real-time Firestore state & verified server storage summary
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [folders, setFolders] = useState<VaultFolder[]>([]);
  const [allDocuments, setAllDocuments] = useState<VaultDocument[]>([]);
  const [storageSummary, setStorageSummary] = useState<StorageSummary | null>(null);
  const [vaultLoading, setVaultLoading] = useState(false);

  // Navigation state
  const [section, setSection] = useState<AppSection>('dashboard');
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(null);
  const [initialSearch, setInitialSearch] = useState('');

  // Theme state
  const [theme, setTheme] = useState<ThemePreference>(() => {
    const saved = window.localStorage.getItem('rikzen_theme');
    if (saved === 'light' || saved === 'dark' || saved === 'system') return saved;
    return 'light';
  });
  const [resolvedDark, setResolvedDark] = useState(false);

  // Modal state
  const [uploadModalOpen, setUploadModalOpen] = useState(false);
  const [uploadDefaultFolderId, setUploadDefaultFolderId] = useState<string | undefined>(undefined);
  const [previewDocId, setPreviewDocId] = useState<string | null>(null);
  const [folderModalOpen, setFolderModalOpen] = useState(false);
  const [editingFolder, setEditingFolder] = useState<VaultFolder | null>(null);
  const [deletingFolder, setDeletingFolder] = useState<VaultFolder | null>(null);
  const [movingDocs, setMovingDocs] = useState<VaultDocument[] | null>(null);
  const [downloadOptionsDocId, setDownloadOptionsDocId] = useState<string | null>(null);
  const [downloadTask, setDownloadTask] = useState<{
    doc: VaultDocument;
    filename: string;
    extension: string;
    loadedBytes: number;
    totalBytes: number;
    percent: number;
    indeterminate?: boolean;
    status: 'downloading' | 'error';
    error?: string;
  } | null>(null);

  const lastSyncedStorageRef = useRef<number | null>(null);
  const repairedMetadataUidRef = useRef<string | null>(null);
  const downloadAbortRef = useRef<AbortController | null>(null);

  // Apply light/dark theme to <html>
  useEffect(() => {
    const apply = () => {
      const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
      const isDark = theme === 'dark' || (theme === 'system' && prefersDark);
      setResolvedDark(isDark);
      document.documentElement.classList.toggle('dark', isDark);
    };
    apply();
    window.localStorage.setItem('rikzen_theme', theme);

    const media = window.matchMedia('(prefers-color-scheme: dark)');
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, [theme]);

  // Listen to Firebase Auth state
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (firebaseUser) => {
      setUser(firebaseUser);
      setAuthReady(true);
      if (!firebaseUser) {
        setProfile(null);
        setFolders([]);
        setAllDocuments([]);
        setStorageSummary(null);
        setSelectedFolderId(null);
        setPreviewDocId(null);
        setDownloadOptionsDocId(null);
        setSection('dashboard');
        downloadAbortRef.current?.abort();
        downloadAbortRef.current = null;
        setDownloadTask(null);
        clearBinaryCache();
        lastSyncedStorageRef.current = null;
        repairedMetadataUidRef.current = null;
      }
    });
    return () => unsub();
  }, []);

  // Bootstrap profile + 13 default folders & attach real-time listeners once authenticated
  useEffect(() => {
    if (!user) return;
    let active = true;
    let unsubProfile: (() => void) | null = null;
    let unsubFolders: (() => void) | null = null;
    let unsubDocs: (() => void) | null = null;

    setVaultLoading(true);

    fetchStorageSummary()
      .then((summary) => {
        if (active) setStorageSummary(summary);
      })
      .catch(() => {
        // Fallback gracefully to Firestore byte totals if storage summary is temporarily unreachable
      });

    ensureProfileAndDefaultFolders(user)
      .then(() => {
        if (!active) return;
        unsubProfile = subscribeProfile(user.uid, (p) => {
          setProfile(p);
          if (p?.theme) {
            setTheme(p.theme);
          }
        });
        unsubFolders = subscribeFolders(user.uid, (f) => {
          setFolders(f);
        });
        unsubDocs = subscribeDocuments(user.uid, (docs) => {
          setAllDocuments(docs);
          setVaultLoading(false);
        });
      })
      .catch((err) => {
        if (!active) return;
        setVaultLoading(false);
        notify(
          'Could not initialize vault',
          'error',
          err instanceof Error ? err.message : 'Please reload and try again.'
        );
      });

    return () => {
      active = false;
      unsubProfile?.();
      unsubFolders?.();
      unsubDocs?.();
    };
  }, [user, notify]);

  const activeDocuments = useMemo(
    () => allDocuments.filter((d) => !d.deletedAt),
    [allDocuments]
  );

  const deletedDocuments = useMemo(
    () => allDocuments.filter((d) => Boolean(d.deletedAt)),
    [allDocuments]
  );

  const totalStorageBytes = useMemo(
    () => allDocuments.reduce((sum, d) => sum + d.fileSize, 0),
    [allDocuments]
  );

  // Keep profile.storageUsedBytes synced in Firestore when actual byte total changes
  useEffect(() => {
    if (!user || !profile || vaultLoading) return;
    if (profile.storageUsedBytes === totalStorageBytes) {
      lastSyncedStorageRef.current = totalStorageBytes;
      return;
    }
    if (lastSyncedStorageRef.current === totalStorageBytes) return;
    lastSyncedStorageRef.current = totalStorageBytes;
    void syncProfileStorageUsed(user.uid, totalStorageBytes).catch(() => {
      lastSyncedStorageRef.current = null;
    });
  }, [user, profile, totalStorageBytes, vaultLoading]);

  // Silently inspect and safely repair any mismatched file metadata once per signed-in session
  useEffect(() => {
    if (!user || vaultLoading || allDocuments.length === 0) return;
    if (repairedMetadataUidRef.current === user.uid) return;
    repairedMetadataUidRef.current = user.uid;
    void repairMismatchedDocumentMetadata(allDocuments).catch(() => {
      // Non-fatal: never disturb user session
    });
  }, [user, vaultLoading, allDocuments]);

  const activeFolder = useMemo(
    () => (selectedFolderId ? folders.find((f) => f.id === selectedFolderId) ?? null : null),
    [folders, selectedFolderId]
  );

  const previewDoc = useMemo(
    () => (previewDocId ? allDocuments.find((d) => d.id === previewDocId) ?? null : null),
    [allDocuments, previewDocId]
  );

  const downloadOptionsDoc = useMemo(
    () =>
      downloadOptionsDocId
        ? allDocuments.find((d) => d.id === downloadOptionsDocId) ?? null
        : null,
    [allDocuments, downloadOptionsDocId]
  );

  const handleGoogleSignIn = useCallback(async () => {
    setSigningIn(true);
    setAuthError(null);
    try {
      await signInWithPopup(auth, googleAuthProvider);
      notify('Signed in to RIKZEN DOCUMENT', 'success');
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code || '';
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        setAuthError('Sign-in popup was closed before completing. Click Continue with Google to retry.');
      } else if (code === 'auth/popup-blocked') {
        setAuthError('Your browser blocked the Google sign-in popup. Please allow popups for this site.');
      } else {
        setAuthError(
          err instanceof Error ? err.message : 'Unable to sign in with Google. Please try again.'
        );
      }
    } finally {
      setSigningIn(false);
    }
  }, [notify]);

  const handleLogout = useCallback(async () => {
    try {
      await signOut(auth);
      notify('Signed out safely', 'info');
    } catch (err) {
      notify('Sign-out failed', 'error', err instanceof Error ? err.message : 'Please try again.');
    }
  }, [notify]);

  const handleChangeTheme = useCallback(
    async (next: ThemePreference) => {
      setTheme(next);
      if (user) {
        try {
          await updateProfileTheme(user.uid, next);
        } catch {
          // Local theme already applied
        }
      }
    },
    [user]
  );

  const handleQuickToggleTheme = useCallback(() => {
    const next: ThemePreference = resolvedDark ? 'light' : 'dark';
    void handleChangeTheme(next);
  }, [resolvedDark, handleChangeTheme]);

  const handleCancelDownload = useCallback(() => {
    downloadAbortRef.current?.abort();
    downloadAbortRef.current = null;
    setDownloadTask(null);
  }, []);

  const handleDownloadSingle = useCallback(
    async (docItem: VaultDocument) => {
      if (!user) return;
      const trueExtension = resolveDocumentExtension(docItem);

      // For Images and PDFs, open Download Options modal so users can choose Original, PNG, JPG, PDF
      // and (for PDFs) select specific pages or all pages.
      if (isImageExtension(trueExtension) || isPdfExtension(trueExtension)) {
        setDownloadOptionsDocId(docItem.id);
        return;
      }

      downloadAbortRef.current?.abort();
      const controller = new AbortController();
      downloadAbortRef.current = controller;

      const expectedFilename = buildPreservedDownloadFilename(
        docItem.name,
        docItem.originalFilename,
        trueExtension
      );

      setDownloadTask({
        doc: docItem,
        filename: expectedFilename,
        extension: trueExtension,
        loadedBytes: 0,
        totalBytes: docItem.fileSize || 0,
        percent: 0,
        status: 'downloading',
      });

      try {
        if (docItem.fileSize <= MAX_CLOUD_PERSISTED_FILE_BYTES) {
          const loaded = await loadDocumentBinary({
            docItem,
            userId: user.uid,
            signal: controller.signal,
            onProgress: (snap) => {
              if (controller.signal.aborted) return;
              setDownloadTask((prev) =>
                prev && prev.doc.id === docItem.id
                  ? {
                      ...prev,
                      loadedBytes: snap.loadedBytes,
                      totalBytes: snap.totalBytes,
                      percent: snap.percent,
                      indeterminate: snap.indeterminate,
                      status: 'downloading',
                    }
                  : prev
              );
            },
          });
          triggerBlobDownload(loaded.blob, loaded.filename);
          if (downloadAbortRef.current === controller) {
            downloadAbortRef.current = null;
          }
          setDownloadTask(null);
          notify(
            `Downloaded original ${loaded.fileExtension.toUpperCase()}`,
            'success',
            loaded.filename
          );
          return;
        }

        const result = await downloadOriginalDocument({
          storagePath: docItem.storagePath,
          preferredName: docItem.name,
          originalFilename: docItem.originalFilename,
          expectedExtension: trueExtension,
          expectedSize: docItem.fileSize,
          signal: controller.signal,
          onProgress: (snap) => {
            if (controller.signal.aborted) return;
            setDownloadTask((prev) =>
              prev && prev.doc.id === docItem.id
                ? {
                    ...prev,
                    loadedBytes: snap.loadedBytes,
                    totalBytes: snap.totalBytes,
                    percent: snap.percent,
                    indeterminate: snap.indeterminate,
                    status: 'downloading',
                  }
                : prev
            );
          },
        });

        if (downloadAbortRef.current === controller) {
          downloadAbortRef.current = null;
        }
        setDownloadTask(null);
        notify(
          `Downloaded original ${trueExtension.toUpperCase()}`,
          'success',
          result.filename
        );
      } catch (err) {
        if (downloadAbortRef.current === controller) {
          downloadAbortRef.current = null;
        }
        if (err instanceof DOMException && err.name === 'AbortError') {
          setDownloadTask(null);
          return;
        }
        if (err instanceof MissingVaultFileError) {
          setDownloadTask(null);
          setDownloadOptionsDocId(docItem.id);
          return;
        }
        const message =
          err instanceof Error ? err.message : 'Download failed. Please retry.';
        setDownloadTask({
          doc: docItem,
          filename: expectedFilename,
          extension: trueExtension,
          loadedBytes: 0,
          totalBytes: docItem.fileSize || 0,
          percent: 0,
          status: 'error',
          error: message,
        });
        notify('Download failed', 'error', message);
      }
    },
    [user, notify]
  );

  const handleToggleFavorite = useCallback(
    async (docItem: VaultDocument) => {
      try {
        const nextVal = !docItem.isFavorite;
        await toggleDocumentFavorite(docItem.id, nextVal);
        notify(
          nextVal ? 'Added to Favorites' : 'Removed from Favorites',
          'info',
          docItem.name
        );
      } catch (err) {
        notify('Could not update favorite', 'error', err instanceof Error ? err.message : '');
      }
    },
    [notify]
  );

  const handleSaveDocMeta = useCallback(
    async (docId: string, name: string, description: string) => {
      try {
        await updateDocumentMeta({ documentId: docId, name, description });
        notify('Document updated', 'success', name);
      } catch (err) {
        notify('Update failed', 'error', err instanceof Error ? err.message : 'Try again.');
      }
    },
    [notify]
  );

  const handleSoftDelete = useCallback(
    async (docs: VaultDocument[]) => {
      try {
        await softDeleteDocuments(docs);
        if (previewDocId && docs.some((d) => d.id === previewDocId)) {
          setPreviewDocId(null);
        }
        notify(
          docs.length === 1 ? 'Moved to Recycle Bin' : `Moved ${docs.length} documents to Recycle Bin`,
          'info',
          'You can restore them anytime from Recycle Bin.'
        );
      } catch (err) {
        notify('Delete failed', 'error', err instanceof Error ? err.message : 'Try again.');
      }
    },
    [notify, previewDocId]
  );

  const handleRestoreDocument = useCallback(
    async (docItem: VaultDocument) => {
      const existingFolderIds = new Set(folders.map((f) => f.id));
      const fallback =
        folders.find((f) => f.name.toLowerCase().includes('other')) ?? folders[0];
      if (!fallback) {
        notify('Create a folder first before restoring', 'error');
        return;
      }
      try {
        await restoreDocumentFromBin({
          document: docItem,
          existingFolderIds,
          fallbackFolderId: fallback.id,
        });
        notify('Document restored', 'success', docItem.name);
      } catch (err) {
        notify('Restore failed', 'error', err instanceof Error ? err.message : 'Try again.');
      }
    },
    [folders, notify]
  );

  const handlePermanentDelete = useCallback(
    async (docs: VaultDocument[]) => {
      try {
        await permanentlyDeleteDocuments(docs);
        fetchStorageSummary()
          .then((summary) => setStorageSummary(summary))
          .catch(() => {});
        notify(
          docs.length === 1
            ? 'Document permanently deleted'
            : `${docs.length} documents permanently deleted`,
          'success'
        );
      } catch (err) {
        notify(
          'Permanent deletion failed',
          'error',
          err instanceof Error ? err.message : 'Try again.'
        );
      }
    },
    [notify]
  );

  const handleBulkZip = useCallback(
    async (docs: VaultDocument[]) => {
      if (!user || docs.length === 0) return;
      try {
        notify('Preparing ZIP archive...', 'info', `${docs.length} selected files`);
        const entries: Record<string, Uint8Array> = {};
        const usedNames = new Set<string>();
        let packedCount = 0;

        for (const d of docs) {
          try {
            const loaded = await loadDocumentBinary({ docItem: d, userId: user.uid });
            const bytes = new Uint8Array(await loaded.blob.arrayBuffer());
            let entryName = buildPreservedDownloadFilename(
              d.name,
              d.originalFilename,
              loaded.fileExtension
            );
            let counter = 1;
            while (usedNames.has(entryName.toLowerCase())) {
              const suffix = `.${loaded.fileExtension}`;
              const stem = entryName.slice(0, -suffix.length);
              entryName = `${stem} (${counter})${suffix}`;
              counter += 1;
            }
            usedNames.add(entryName.toLowerCase());
            entries[entryName] = bytes;
            packedCount += 1;
          } catch {
            // Skip any legacy file missing from storage
          }
        }

        if (packedCount > 0) {
          const zipped = zipSync(entries, { level: 0 });
          const copy = new Uint8Array(zipped.byteLength);
          copy.set(zipped);
          const zipBlob = new Blob([copy.buffer], { type: 'application/zip' });
          triggerBlobDownload(
            zipBlob,
            `RIKZEN-Documents-${new Date().toISOString().slice(0, 10)}.zip`
          );
          notify('ZIP archive ready', 'success', `${packedCount} files downloaded in original format`);
          return;
        }

        await downloadBulkZip(
          docs.map((d) => ({ storagePath: d.storagePath, name: d.name }))
        );
        notify('ZIP archive ready', 'success', `${docs.length} files downloaded`);
      } catch (err) {
        notify('ZIP download failed', 'error', err instanceof Error ? err.message : 'Try again.');
      }
    },
    [user, notify]
  );

  const handleMoveConfirm = useCallback(
    async (targetFolderId: string) => {
      if (!movingDocs || movingDocs.length === 0) return;
      try {
        await moveDocumentsToFolder(movingDocs, targetFolderId);
        const targetName = folders.find((f) => f.id === targetFolderId)?.name || 'selected folder';
        notify(
          movingDocs.length === 1
            ? `Moved to ${targetName}`
            : `Moved ${movingDocs.length} documents to ${targetName}`,
          'success'
        );
      } catch (err) {
        notify('Move failed', 'error', err instanceof Error ? err.message : 'Try again.');
      }
    },
    [movingDocs, folders, notify]
  );

  const handleSaveFolder = useCallback(
    async (data: { name: string; icon: FolderIconKey }) => {
      if (!user) return;
      if (editingFolder) {
        await updateFolderDetails({
          folderId: editingFolder.id,
          name: data.name,
          icon: data.icon,
        });
        notify('Folder updated', 'success', data.name);
      } else {
        await createCustomFolder({
          uid: user.uid,
          name: data.name,
          icon: data.icon,
          sortOrder: folders.length,
        });
        notify('Folder created', 'success', data.name);
      }
    },
    [user, editingFolder, folders.length, notify]
  );

  const handleDeleteFolderConfirm = useCallback(
    async (params: { actionForDocuments: 'move' | 'trash'; destinationFolderId?: string }) => {
      if (!deletingFolder) return;
      const docsInFolder = allDocuments.filter((d) => d.folderId === deletingFolder.id);
      try {
        await deleteFolderSafely({
          folder: deletingFolder,
          documentsInFolder: docsInFolder,
          actionForDocuments: params.actionForDocuments,
          destinationFolderId: params.destinationFolderId,
        });
        if (selectedFolderId === deletingFolder.id) {
          setSelectedFolderId(null);
        }
        notify('Folder removed safely', 'success', deletingFolder.name);
      } catch (err) {
        notify(
          'Could not delete folder',
          'error',
          err instanceof Error ? err.message : 'Try again.'
        );
      }
    },
    [deletingFolder, allDocuments, selectedFolderId, notify]
  );

  const handleDeleteAccount = useCallback(async () => {
    if (!user) return;
    try {
      await deleteEntireUserAccount(user.uid, allDocuments, folders);
      await signOut(auth);
      notify('Your vault and account data have been erased', 'info');
    } catch (err) {
      notify(
        'Account deletion failed',
        'error',
        err instanceof Error ? err.message : 'Please try again.'
      );
    }
  }, [user, allDocuments, folders, notify]);

  const openUploadModal = (folderId?: string) => {
    setUploadDefaultFolderId(folderId ?? selectedFolderId ?? folders[0]?.id);
    setUploadModalOpen(true);
  };

  // Initial auth loading splash
  if (!authReady) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center bg-[#F8FAFC] dark:bg-[#07101D] gap-4">
        <img src="/icon.svg" alt="RIKZEN DOCUMENT" className="h-12 w-12 rounded-2xl" />
        <div className="h-6 w-6 animate-spin rounded-full border-2 border-slate-300 border-t-[#0B192C] dark:border-slate-700 dark:border-t-white" />
      </div>
    );
  }

  // Unauthenticated Intro & Google Sign-In Screen
  if (!user) {
    return (
      <>
        <IntroScreen
          onGoogleSignIn={handleGoogleSignIn}
          signingIn={signingIn}
          authError={authError}
          darkMode={resolvedDark}
          onToggleTheme={handleQuickToggleTheme}
        />
        <OfflineIndicator />
      </>
    );
  }

  const effectiveQuota =
    storageSummary?.effectiveQuotaBytes ?? profile?.storageQuotaBytes ?? STORAGE_QUOTA_BYTES;
  const displayedUsedBytes = storageSummary
    ? Math.max(storageSummary.usedBytes, totalStorageBytes)
    : totalStorageBytes;
  const remainingBytes = Math.max(0, effectiveQuota - displayedUsedBytes);
  const rawPct = effectiveQuota > 0 ? (displayedUsedBytes / effectiveQuota) * 100 : 0;
  const pctLabel =
    displayedUsedBytes === 0
      ? '0%'
      : rawPct < 0.1
        ? '< 0.1%'
        : `${rawPct < 10 ? rawPct.toFixed(1) : Math.round(rawPct)}%`;
  const barPct = displayedUsedBytes === 0 ? 0 : Math.min(100, Math.max(rawPct, 1.5));

  const navItems: ReadonlyArray<{
    id: AppSection;
    label: string;
    icon: React.FC<{ className?: string }>;
    count?: number;
  }> = [
    { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { id: 'documents', label: 'All Documents', icon: FileText, count: activeDocuments.length },
    { id: 'folders', label: 'Folders', icon: FolderOpen, count: folders.length },
    {
      id: 'favorites',
      label: 'Favorites',
      icon: Star,
      count: activeDocuments.filter((d) => d.isFavorite).length,
    },
    { id: 'recycle-bin', label: 'Recycle Bin', icon: Trash2, count: deletedDocuments.length },
    { id: 'settings', label: 'Settings', icon: Settings },
  ];

  const handleNavChange = (next: AppSection) => {
    setSection(next);
    if (next !== 'folders') {
      setSelectedFolderId(null);
    }
    if (next !== 'documents') {
      setInitialSearch('');
    }
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  };

  return (
    <div className="min-h-screen bg-[#F8FAFC] dark:bg-[#07101D] text-[#0B192C] dark:text-slate-100 flex flex-col lg:flex-row overflow-x-clip">
      {/* Desktop Left Sidebar */}
      <aside className="hidden lg:flex lg:w-64 xl:w-72 shrink-0 flex-col border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B1524] sticky top-0 h-screen">
        <div className="flex h-16 items-center gap-2.5 px-6 border-b border-slate-200/80 dark:border-slate-800/80">
          <img src="/icon.svg" alt="RIKZEN DOCUMENT" className="h-7 w-7 rounded-lg shrink-0" />
          <span className="font-display text-sm font-extrabold tracking-tight text-[#0B192C] dark:text-white whitespace-nowrap">
            RIKZEN DOCUMENT
          </span>
        </div>

        <div className="p-4">
          <button
            type="button"
            onClick={() => openUploadModal()}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#0B192C] dark:bg-white py-2.5 px-4 text-sm font-semibold text-white dark:text-[#0B192C] hover:opacity-90 transition cursor-pointer whitespace-nowrap"
          >
            <UploadCloud className="h-4 w-4 shrink-0" />
            <span>Upload Documents</span>
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto px-3 space-y-1" aria-label="Primary navigation">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = section === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleNavChange(item.id)}
                className={`flex w-full items-center justify-between rounded-xl px-3.5 py-2.5 text-sm font-medium transition cursor-pointer ${
                  active
                    ? 'bg-slate-100 dark:bg-[#13233A] text-[#0B192C] dark:text-white font-semibold'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/50 hover:text-[#0B192C] dark:hover:text-white'
                }`}
              >
                <span className="flex items-center gap-3 min-w-0">
                  <Icon className="h-4 w-4 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </span>
                {typeof item.count === 'number' && item.count > 0 && (
                  <span className="font-mono text-xs text-slate-400 dark:text-slate-400 tabular-nums">
                    {item.count}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Sidebar Storage & Footer Utilities */}
        <div className="border-t border-slate-200 dark:border-slate-800 p-4 space-y-3">
          <div className="space-y-1.5 px-1">
            <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
              <span>Vault Storage</span>
              <span className="font-mono tabular-nums">{pctLabel}</span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
              <div
                className="h-full rounded-full bg-[#0B192C] dark:bg-blue-400 transition-all"
                style={{ width: `${barPct}%` }}
              />
            </div>
            <p className="font-mono text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
              {formatBytes(displayedUsedBytes)} of {formatBytes(effectiveQuota)}
            </p>
          </div>

          <PWAInstallButton fullWidth />

          <div className="flex items-center justify-between gap-2 pt-1">
            <button
              type="button"
              onClick={handleQuickToggleTheme}
              aria-label="Toggle theme"
              className="flex flex-1 items-center justify-center gap-2 rounded-xl border border-slate-200 dark:border-slate-700 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition cursor-pointer whitespace-nowrap"
            >
              {resolvedDark ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
              <span>{resolvedDark ? 'Light' : 'Dark'}</span>
            </button>
            <button
              type="button"
              onClick={() => void handleLogout()}
              aria-label="Sign out"
              className="flex flex-1 items-center justify-center gap-2 rounded-xl border border-slate-200 dark:border-slate-700 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50/50 dark:hover:bg-rose-950/30 transition cursor-pointer whitespace-nowrap"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>Logout</span>
            </button>
          </div>
        </div>
      </aside>

      {/* Mobile Compact Top Header (<= 56px) */}
      <header className="lg:hidden sticky top-0 z-30 flex h-14 items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-[#0B1524]/95 px-4">
        <button
          type="button"
          onClick={() => handleNavChange('dashboard')}
          className="flex items-center gap-2 font-display text-sm font-extrabold tracking-tight text-[#0B192C] dark:text-white whitespace-nowrap shrink-0 cursor-pointer"
        >
          <img src="/icon.svg" alt="RIKZEN DOCUMENT" className="h-6 w-6 rounded-md shrink-0" />
          <span>RIKZEN DOCUMENT</span>
        </button>

        <div className="flex items-center gap-1.5 shrink-0">
          <PWAInstallButton compact />
          <button
            type="button"
            onClick={handleQuickToggleTheme}
            aria-label="Toggle color theme"
            className="inline-flex h-10 w-10 items-center justify-center rounded-xl text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            {resolvedDark ? <Sun className="h-4.5 w-4.5" /> : <Moon className="h-4.5 w-4.5" />}
          </button>
          <button
            type="button"
            onClick={() => handleNavChange('recycle-bin')}
            aria-label="Open Recycle Bin"
            className={`inline-flex h-10 w-10 items-center justify-center rounded-xl cursor-pointer ${
              section === 'recycle-bin'
                ? 'bg-slate-100 dark:bg-slate-800 text-[#0B192C] dark:text-white'
                : 'text-slate-600 dark:text-slate-300'
            }`}
          >
            <Trash2 className="h-4.5 w-4.5" />
          </button>
        </div>
      </header>

      {/* Main Content Area */}
      <main className="flex-1 min-w-0 px-4 sm:px-6 lg:px-10 pt-6 pb-24 lg:py-8">
        <div className="mx-auto max-w-6xl">
          {section === 'dashboard' && (
            <DashboardView
              profile={profile}
              folders={folders}
              activeDocuments={activeDocuments}
              totalStorageBytes={totalStorageBytes}
              storageSummary={storageSummary}
              loading={vaultLoading}
              onOpenUpload={openUploadModal}
              onOpenCreateFolder={() => {
                setEditingFolder(null);
                setFolderModalOpen(true);
              }}
              onSelectFolder={(folderId) => {
                setSelectedFolderId(folderId);
                setSection('folders');
              }}
              onNavigateAllDocuments={(queryText) => {
                setInitialSearch(queryText || '');
                setSection('documents');
              }}
              onNavigateFolders={() => {
                setSelectedFolderId(null);
                setSection('folders');
              }}
              onNavigateFavorites={() => setSection('favorites')}
              onPreview={(d) => setPreviewDocId(d.id)}
              onDownload={(d) => void handleDownloadSingle(d)}
              onToggleFavorite={(d) => void handleToggleFavorite(d)}
              onMove={(d) => setMovingDocs([d])}
              onDelete={(d) => void handleSoftDelete([d])}
            />
          )}

          {section === 'documents' && (
            <DocumentsView
              mode="all"
              folders={folders}
              documents={activeDocuments}
              initialSearch={initialSearch}
              onOpenUpload={openUploadModal}
              onPreview={(d) => setPreviewDocId(d.id)}
              onDownload={(d) => void handleDownloadSingle(d)}
              onToggleFavorite={(d) => void handleToggleFavorite(d)}
              onMoveSingle={(d) => setMovingDocs([d])}
              onDeleteSingle={(d) => void handleSoftDelete([d])}
              onBulkMove={(docs) => setMovingDocs(docs)}
              onBulkDelete={handleSoftDelete}
              onBulkZip={handleBulkZip}
            />
          )}

          {section === 'folders' && !activeFolder && (
            <FoldersView
              folders={folders}
              activeDocuments={activeDocuments}
              onSelectFolder={(folderId) => setSelectedFolderId(folderId)}
              onCreateFolder={() => {
                setEditingFolder(null);
                setFolderModalOpen(true);
              }}
              onEditFolder={(folder) => {
                setEditingFolder(folder);
                setFolderModalOpen(true);
              }}
              onDeleteFolder={(folder) => setDeletingFolder(folder)}
              onUploadToFolder={(folderId) => openUploadModal(folderId)}
            />
          )}

          {section === 'folders' && activeFolder && (
            <DocumentsView
              mode="folder"
              activeFolder={activeFolder}
              folders={folders}
              documents={activeDocuments}
              onBackToFolders={() => setSelectedFolderId(null)}
              onEditFolder={(folder) => {
                setEditingFolder(folder);
                setFolderModalOpen(true);
              }}
              onDeleteFolder={(folder) => setDeletingFolder(folder)}
              onOpenUpload={openUploadModal}
              onPreview={(d) => setPreviewDocId(d.id)}
              onDownload={(d) => void handleDownloadSingle(d)}
              onToggleFavorite={(d) => void handleToggleFavorite(d)}
              onMoveSingle={(d) => setMovingDocs([d])}
              onDeleteSingle={(d) => void handleSoftDelete([d])}
              onBulkMove={(docs) => setMovingDocs(docs)}
              onBulkDelete={handleSoftDelete}
              onBulkZip={handleBulkZip}
            />
          )}

          {section === 'favorites' && (
            <DocumentsView
              mode="favorites"
              folders={folders}
              documents={activeDocuments}
              onOpenUpload={openUploadModal}
              onPreview={(d) => setPreviewDocId(d.id)}
              onDownload={(d) => void handleDownloadSingle(d)}
              onToggleFavorite={(d) => void handleToggleFavorite(d)}
              onMoveSingle={(d) => setMovingDocs([d])}
              onDeleteSingle={(d) => void handleSoftDelete([d])}
              onBulkMove={(docs) => setMovingDocs(docs)}
              onBulkDelete={handleSoftDelete}
              onBulkZip={handleBulkZip}
            />
          )}

          {section === 'recycle-bin' && (
            <Suspense
              fallback={
                <div className="h-48 rounded-2xl bg-slate-200/60 dark:bg-slate-800/50 animate-pulse" />
              }
            >
              <RecycleBinView
                deletedDocuments={deletedDocuments}
                folders={folders}
                onRestore={handleRestoreDocument}
                onPermanentDelete={handlePermanentDelete}
              />
            </Suspense>
          )}

          {section === 'settings' && (
            <Suspense
              fallback={
                <div className="h-48 rounded-2xl bg-slate-200/60 dark:bg-slate-800/50 animate-pulse" />
              }
            >
              <SettingsView
                profile={profile}
                activeDocuments={activeDocuments}
                deletedDocuments={deletedDocuments}
                storageSummary={storageSummary}
                theme={theme}
                onChangeTheme={handleChangeTheme}
                onLogout={handleLogout}
                onDeleteAccount={handleDeleteAccount}
              />
            </Suspense>
          )}
        </div>
      </main>

      {/* Mobile Bottom Navigation Bar (Thumb-Zone Ergonomics, 5 destinations >= 44px) */}
      <nav
        aria-label="Mobile bottom navigation"
        className="lg:hidden fixed bottom-0 left-0 right-0 z-40 border-t border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-[#0B1524]/95 pb-safe"
      >
        <div className="grid grid-cols-5 items-center h-16 px-1">
          <button
            type="button"
            onClick={() => handleNavChange('dashboard')}
            className={`flex min-h-[44px] flex-col items-center justify-center gap-0.5 text-[10px] font-semibold cursor-pointer ${
              section === 'dashboard'
                ? 'text-[#0B192C] dark:text-white'
                : 'text-slate-400 dark:text-slate-500'
            }`}
          >
            <LayoutDashboard className="h-5 w-5" />
            <span>Home</span>
          </button>

          <button
            type="button"
            onClick={() => handleNavChange('folders')}
            className={`flex min-h-[44px] flex-col items-center justify-center gap-0.5 text-[10px] font-semibold cursor-pointer ${
              section === 'folders'
                ? 'text-[#0B192C] dark:text-white'
                : 'text-slate-400 dark:text-slate-500'
            }`}
          >
            <FolderOpen className="h-5 w-5" />
            <span>Folders</span>
          </button>

          <div className="flex items-center justify-center">
            <button
              type="button"
              onClick={() => openUploadModal()}
              aria-label="Upload documents"
              className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[#0B192C] dark:bg-white text-white dark:text-[#0B192C] shadow-md active:scale-95 transition cursor-pointer"
            >
              <Plus className="h-5 w-5" />
            </button>
          </div>

          <button
            type="button"
            onClick={() => handleNavChange('documents')}
            className={`flex min-h-[44px] flex-col items-center justify-center gap-0.5 text-[10px] font-semibold cursor-pointer ${
              section === 'documents' || section === 'favorites'
                ? 'text-[#0B192C] dark:text-white'
                : 'text-slate-400 dark:text-slate-500'
            }`}
          >
            <FileText className="h-5 w-5" />
            <span>Files</span>
          </button>

          <button
            type="button"
            onClick={() => handleNavChange('settings')}
            className={`flex min-h-[44px] flex-col items-center justify-center gap-0.5 text-[10px] font-semibold cursor-pointer ${
              section === 'settings'
                ? 'text-[#0B192C] dark:text-white'
                : 'text-slate-400 dark:text-slate-500'
            }`}
          >
            <Settings className="h-5 w-5" />
            <span>Settings</span>
          </button>
        </div>
      </nav>

      {/* Modals (lazy-loaded on demand) */}
      {uploadModalOpen && (
        <Suspense fallback={null}>
          <UploadModal
            open={uploadModalOpen}
            uid={user.uid}
            folders={folders}
            existingDocuments={allDocuments}
            defaultFolderId={uploadDefaultFolderId}
            remainingBytes={remainingBytes}
            onClose={() => setUploadModalOpen(false)}
            onStorageSummaryUpdate={setStorageSummary}
            onUploadComplete={(count) => {
              notify(
                count === 1 ? 'Document uploaded securely' : `${count} documents uploaded securely`,
                'success'
              );
            }}
          />
        </Suspense>
      )}

      {previewDoc && (
        <Suspense fallback={null}>
          <PreviewModal
            document={previewDoc}
            userId={user.uid}
            folder={folders.find((f) => f.id === previewDoc.folderId)}
            onClose={() => setPreviewDocId(null)}
            onDownload={handleDownloadSingle}
            onOpenDownloadOptions={(docItem) => setDownloadOptionsDocId(docItem.id)}
            onDocumentRestored={(newDocId) => setPreviewDocId(newDocId)}
            onSaveMeta={handleSaveDocMeta}
            onToggleFavorite={handleToggleFavorite}
            onRequestMove={(docItem) => setMovingDocs([docItem])}
            onRequestDelete={(docItem) => handleSoftDelete([docItem])}
            onNotify={notify}
          />
        </Suspense>
      )}

      {downloadOptionsDoc && (
        <Suspense fallback={null}>
          <DownloadOptionsModal
            document={downloadOptionsDoc}
            userId={user.uid}
            onClose={() => setDownloadOptionsDocId(null)}
            onDocumentRestored={(newDocId) => {
              if (previewDocId === downloadOptionsDoc.id) {
                setPreviewDocId(newDocId);
              }
            }}
            onNotify={notify}
          />
        </Suspense>
      )}

      <FolderEditorModal
        open={folderModalOpen}
        folder={editingFolder}
        onSave={handleSaveFolder}
        onClose={() => {
          setFolderModalOpen(false);
          setEditingFolder(null);
        }}
      />

      <DeleteFolderModal
        open={Boolean(deletingFolder)}
        folder={deletingFolder}
        documentCount={
          deletingFolder
            ? activeDocuments.filter((d) => d.folderId === deletingFolder.id).length
            : 0
        }
        otherFolders={folders.filter((f) => f.id !== deletingFolder?.id)}
        onConfirm={handleDeleteFolderConfirm}
        onClose={() => setDeletingFolder(null)}
      />

      <MoveModal
        open={Boolean(movingDocs && movingDocs.length > 0)}
        itemCount={movingDocs?.length || 0}
        currentFolderId={movingDocs?.length === 1 ? movingDocs[0].folderId : undefined}
        folders={folders}
        onMove={handleMoveConfirm}
        onClose={() => setMovingDocs(null)}
      />

      {downloadTask && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-20 left-4 lg:bottom-6 lg:left-72 xl:left-80 z-50 w-[calc(100%-2rem)] max-w-xs rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0F1B2E] p-3.5 shadow-lg"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <div
                className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${
                  downloadTask.status === 'error'
                    ? 'bg-rose-50 dark:bg-rose-950/50 text-rose-600 dark:text-rose-400'
                    : 'bg-slate-100 dark:bg-slate-800 text-[#0B192C] dark:text-white'
                }`}
              >
                <Download className="h-4 w-4" />
              </div>
              <div className="min-w-0">
                <p className="truncate text-xs font-semibold text-[#0B192C] dark:text-white">
                  {downloadTask.filename}
                </p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  {downloadTask.status === 'error'
                    ? downloadTask.error || 'Download failed'
                    : downloadTask.indeterminate
                      ? `Streaming original ${downloadTask.extension.toUpperCase()}...`
                      : `${formatBytes(downloadTask.loadedBytes)} / ${formatBytes(
                          downloadTask.totalBytes
                        )} (${downloadTask.percent}%)`}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={handleCancelDownload}
              aria-label="Cancel or dismiss download"
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          {downloadTask.status === 'downloading' ? (
            <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
              <div
                className="h-full rounded-full bg-[#0B192C] dark:bg-blue-400 transition-all duration-150"
                style={{ width: `${Math.max(5, downloadTask.percent)}%` }}
              />
            </div>
          ) : (
            <div className="mt-2.5 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => void handleDownloadSingle(downloadTask.doc)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B192C] dark:bg-white px-2.5 py-1.5 text-xs font-semibold text-white dark:text-[#0B192C] hover:opacity-90 cursor-pointer"
              >
                <RefreshCw className="h-3 w-3" />
                <span>Retry Download</span>
              </button>
            </div>
          )}
        </div>
      )}

      <OfflineIndicator />
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <ToastProvider>
        <VaultAppInner />
      </ToastProvider>
    </ErrorBoundary>
  );
}
