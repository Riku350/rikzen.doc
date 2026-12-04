import React, { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  FileText,
  Film,
  Image as ImageIcon,
  RefreshCw,
  Trash2,
  UploadCloud,
  WifiOff,
  X,
  XCircle,
} from 'lucide-react';
import {
  cancelResumableUpload,
  getAdaptiveTransferSettings,
  uploadFileSmart,
} from '../lib/api.ts';
import {
  deleteDocumentCloudChunks,
  MAX_CLOUD_PERSISTED_FILE_BYTES,
  persistFileToCloudChunks,
  putBinaryInCache,
  validateClientFileMagicBytes,
  type CloudUploadResumeState,
} from '../lib/cloudFileStore.ts';
import { createDocumentRecord } from '../lib/vaultService.ts';
import {
  ACCEPT_FILE_INPUT,
  ALLOWED_EXTENSIONS,
  buildPreservedDownloadFilename,
  EXTENSION_TO_MIME,
  formatBytes,
  formatSpeed,
  generateSafeId,
  getFileExtension,
  isImageExtension,
  isVideoExtension,
  MAX_FILE_SIZE_BYTES,
  stripExtension,
  VALIDATION_LIMITS,
  type AllowedExtension,
  type StorageSummary,
  type VaultDocument,
  type VaultFolder,
} from '../types/vault.ts';

interface UploadQueueItem {
  localId: string;
  documentId: string;
  resumableUploadId?: string;
  cloudResumeState?: CloudUploadResumeState;
  file: File;
  extension: string;
  customName: string;
  description: string;
  showNote: boolean;
  folderId: string;
  progress: number;
  loadedBytes: number;
  speedBytesPerSec: number;
  attempt: number;
  status: 'queued' | 'uploading' | 'retrying' | 'finalizing' | 'done' | 'error' | 'canceled';
  isValidationError?: boolean;
  error?: string;
}

interface UploadModalProps {
  open: boolean;
  uid: string;
  folders: VaultFolder[];
  existingDocuments: VaultDocument[];
  defaultFolderId?: string;
  remainingBytes: number;
  onClose: () => void;
  onUploadComplete: (uploadedCount: number) => void;
  onStorageSummaryUpdate?: (summary: StorageSummary) => void;
}

export const UploadModal: React.FC<UploadModalProps> = ({
  open,
  uid,
  folders,
  existingDocuments,
  defaultFolderId,
  remainingBytes,
  onClose,
  onUploadComplete,
  onStorageSummaryUpdate,
}) => {
  const [selectedFolderId, setSelectedFolderId] = useState<string>('');
  const [queue, setQueue] = useState<UploadQueueItem[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [isUploadingAll, setIsUploadingAll] = useState(false);
  const [isOffline, setIsOffline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine === false : false
  );

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const abortMapRef = useRef<Map<string, AbortController>>(new Map());
  const inFlightIdsRef = useRef<Set<string>>(new Set());
  const queueRef = useRef<UploadQueueItem[]>([]);
  queueRef.current = queue;

  const transferSettings = getAdaptiveTransferSettings();

  useEffect(() => {
    const onOnline = () => setIsOffline(false);
    const onOffline = () => setIsOffline(true);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  useEffect(() => {
    if (open) {
      const initialFolder =
        (defaultFolderId && folders.some((f) => f.id === defaultFolderId)
          ? defaultFolderId
          : folders[0]?.id) ?? '';
      setSelectedFolderId(initialFolder);
    } else {
      abortMapRef.current.forEach((ctrl) => ctrl.abort());
      abortMapRef.current.clear();
      inFlightIdsRef.current.clear();
      setQueue([]);
      setIsUploadingAll(false);
    }
  }, [open, defaultFolderId, folders]);

  if (!open) return null;

  const disambiguateName = (rawBaseName: string, folderId: string, pendingNames: Set<string>) => {
    const clean = rawBaseName.trim().slice(0, VALIDATION_LIMITS.docNameMax) || 'Document';
    const existingInFolder = new Set(
      existingDocuments
        .filter((d) => !d.deletedAt && d.folderId === folderId)
        .map((d) => d.name.toLowerCase())
    );
    let candidate = clean;
    let counter = 2;
    while (
      existingInFolder.has(candidate.toLowerCase()) ||
      pendingNames.has(candidate.toLowerCase())
    ) {
      candidate = `${clean} (${counter})`.slice(0, VALIDATION_LIMITS.docNameMax);
      counter += 1;
    }
    pendingNames.add(candidate.toLowerCase());
    return candidate;
  };

  const addFilesToQueue = (fileList: FileList | File[]) => {
    const incoming = Array.from(fileList);
    const pendingNames = new Set(queueRef.current.map((q) => q.customName.toLowerCase()));
    const targetFolder = selectedFolderId || folders[0]?.id || '';
    let plannedBytes = queueRef.current
      .filter(
        (q) =>
          q.status === 'queued' ||
          q.status === 'uploading' ||
          q.status === 'retrying' ||
          (q.status === 'error' && !q.isValidationError)
      )
      .reduce((sum, q) => sum + q.file.size, 0);

    const nextItems: UploadQueueItem[] = incoming.map((file) => {
      const ext = getFileExtension(file.name);
      const isSupported = ALLOWED_EXTENSIONS.includes(ext as AllowedExtension);
      const isTooLarge = file.size > MAX_FILE_SIZE_BYTES;
      const isEmpty = file.size === 0;
      const exceedsQuota = plannedBytes + file.size > remainingBytes;

      let status: UploadQueueItem['status'] = 'queued';
      let isValidationError = false;
      let error: string | undefined;

      if (!isSupported) {
        status = 'error';
        isValidationError = true;
        error =
          'Unsupported format. Allowed: JPG, JPEG, PNG, WEBP, PDF, DOC, DOCX, MP4, WEBM, MOV.';
      } else if (isEmpty) {
        status = 'error';
        isValidationError = true;
        error = 'This file is empty (0 bytes).';
      } else if (isTooLarge) {
        status = 'error';
        isValidationError = true;
        error = `File exceeds the ${formatBytes(MAX_FILE_SIZE_BYTES)} per-file limit.`;
      } else if (exceedsQuota) {
        status = 'error';
        isValidationError = true;
        error = `Not enough storage space remaining (${formatBytes(remainingBytes)} free).`;
      } else {
        plannedBytes += file.size;
      }

      return {
        localId: `${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
        documentId: generateSafeId('doc'),
        file,
        extension: ext,
        customName: disambiguateName(stripExtension(file.name), targetFolder, pendingNames),
        description: '',
        showNote: false,
        folderId: targetFolder,
        progress: 0,
        loadedBytes: 0,
        speedBytesPerSec: 0,
        attempt: 1,
        status,
        isValidationError,
        error,
      };
    });

    setQueue((prev) => [...prev, ...nextItems]);
  };

  const updateItem = (localId: string, patch: Partial<UploadQueueItem>) => {
    setQueue((prev) =>
      prev.map((item) => (item.localId === localId ? { ...item, ...patch } : item))
    );
  };

  const removeItem = (localId: string) => {
    const target = queueRef.current.find((i) => i.localId === localId);
    const ctrl = abortMapRef.current.get(localId);
    if (ctrl) {
      ctrl.abort();
      abortMapRef.current.delete(localId);
    }
    inFlightIdsRef.current.delete(localId);
    if (target && target.status !== 'done') {
      if (target.resumableUploadId) {
        void cancelResumableUpload(target.resumableUploadId);
      }
      if (target.cloudResumeState && target.cloudResumeState.completedIndices.size > 0) {
        void deleteDocumentCloudChunks(target.documentId, uid);
      }
    }
    setQueue((prev) => prev.filter((item) => item.localId !== localId));
  };

  const cancelItemUpload = (localId: string) => {
    const ctrl = abortMapRef.current.get(localId);
    if (ctrl) {
      ctrl.abort();
      abortMapRef.current.delete(localId);
    }
    inFlightIdsRef.current.delete(localId);
    updateItem(localId, {
      status: 'canceled',
      speedBytesPerSec: 0,
      error: 'Upload paused. Tap Resume to continue from where it stopped.',
    });
  };

  const uploadSingleItem = async (itemId: string): Promise<boolean> => {
    const current = queueRef.current.find((q) => q.localId === itemId);
    if (!current || current.status === 'done' || current.isValidationError) return false;
    if (inFlightIdsRef.current.has(itemId)) return false;

    const targetFolderId = current.folderId || selectedFolderId;
    if (!targetFolderId) {
      updateItem(itemId, { status: 'error', error: 'Select a destination folder first.' });
      return false;
    }

    const typedExt = current.extension as AllowedExtension;
    if (!ALLOWED_EXTENSIONS.includes(typedExt)) {
      updateItem(itemId, {
        status: 'error',
        isValidationError: true,
        error: 'Unsupported file format.',
      });
      return false;
    }

    inFlightIdsRef.current.add(itemId);
    const controller = new AbortController();
    abortMapRef.current.set(itemId, controller);
    updateItem(itemId, {
      status: 'uploading',
      error: undefined,
      speedBytesPerSec: 0,
    });

    const useDirectCloudVault = current.file.size <= MAX_CLOUD_PERSISTED_FILE_BYTES;

    try {
      // 1. Verify actual binary file signature before consuming mobile bandwidth
      const validHeader = await validateClientFileMagicBytes(current.file, typedExt);
      if (!validHeader) {
        updateItem(itemId, {
          status: 'error',
          isValidationError: true,
          speedBytesPerSec: 0,
          error: `File content does not match a valid .${typedExt.toUpperCase()} file.`,
        });
        return false;
      }

      if (useDirectCloudVault) {
        // Fast, mobile-resilient, permanent Cloud Firestore chunked upload (256 KB / 512 KB / 700 KB chunks)
        // Works directly on Android Chrome, iOS Safari, 2G/3G/4G/5G/Wi-Fi with true chunk-level resume.
        const canonicalMime = EXTENSION_TO_MIME[typedExt];
        const storagePath = `${uid}/${targetFolderId}/${current.documentId}.${typedExt}`;
        const originalFilename = buildPreservedDownloadFilename(
          current.file.name,
          current.file.name,
          typedExt
        );

        await persistFileToCloudChunks({
          documentId: current.documentId,
          userId: uid,
          file: current.file,
          resumeState: current.cloudResumeState,
          signal: controller.signal,
          onResumeStateReady: (resumeState) => {
            updateItem(itemId, { cloudResumeState: resumeState });
          },
          onProgress: (snap) => {
            updateItem(itemId, {
              progress: snap.percent,
              loadedBytes: snap.loadedBytes,
              speedBytesPerSec: snap.speedBytesPerSec,
              attempt: snap.attempt,
              status:
                snap.phase === 'retrying'
                  ? 'retrying'
                  : snap.phase === 'finalizing'
                    ? 'finalizing'
                    : 'uploading',
            });
          },
        });

        const latest = queueRef.current.find((q) => q.localId === itemId) ?? current;
        await createDocumentRecord({
          id: current.documentId,
          userId: uid,
          folderId: targetFolderId,
          name: latest.customName.trim() || stripExtension(current.file.name) || 'Document',
          originalFilename,
          storagePath,
          fileType: canonicalMime,
          fileExtension: typedExt,
          fileSize: current.file.size,
          description: latest.description.trim(),
        });

        // Cache locally for instant 0ms Preview / Download right after upload
        putBinaryInCache(
          current.documentId,
          storagePath,
          current.file,
          canonicalMime,
          typedExt
        );

        updateItem(itemId, {
          status: 'done',
          progress: 100,
          loadedBytes: current.file.size,
          speedBytesPerSec: 0,
          cloudResumeState: undefined,
          resumableUploadId: undefined,
          error: undefined,
        });
        return true;
      }

      // Huge files (> 50 MB up to 500 MB): Server-side resumable chunked upload
      const uploaded = await uploadFileSmart({
        file: current.file,
        folderId: targetFolderId,
        documentId: current.documentId,
        resumeUploadId: current.resumableUploadId,
        signal: controller.signal,
        onUploadIdCreated: (uploadId) => {
          updateItem(itemId, { resumableUploadId: uploadId });
        },
        onProgress: (snap) => {
          updateItem(itemId, {
            progress: snap.percent,
            loadedBytes: snap.loadedBytes,
            speedBytesPerSec: snap.speedBytesPerSec,
            attempt: snap.attempt,
            status:
              snap.phase === 'retrying'
                ? 'retrying'
                : snap.phase === 'finalizing'
                  ? 'finalizing'
                  : 'uploading',
          });
        },
      });

      if (uploaded.storageSummary && onStorageSummaryUpdate) {
        onStorageSummaryUpdate(uploaded.storageSummary);
      }

      const latest = queueRef.current.find((q) => q.localId === itemId) ?? current;
      await createDocumentRecord({
        id: current.documentId,
        userId: uid,
        folderId: targetFolderId,
        name: latest.customName.trim() || stripExtension(current.file.name) || 'Document',
        originalFilename: uploaded.originalFilename,
        storagePath: uploaded.storagePath,
        fileType: uploaded.fileType,
        fileExtension: uploaded.fileExtension,
        fileSize: uploaded.fileSize,
        description: latest.description.trim(),
      });

      updateItem(itemId, {
        status: 'done',
        progress: 100,
        loadedBytes: uploaded.fileSize,
        speedBytesPerSec: 0,
        resumableUploadId: undefined,
        error: undefined,
      });
      return true;
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        updateItem(itemId, {
          status: 'canceled',
          speedBytesPerSec: 0,
          error: 'Upload paused. Tap Resume to continue.',
        });
        return false;
      }
      // Keep completed chunks intact so clicking Retry/Resume skips already-uploaded chunks
      updateItem(itemId, {
        status: 'error',
        speedBytesPerSec: 0,
        error:
          err instanceof Error
            ? err.message
            : 'Upload interrupted. Check your connection and tap Retry.',
      });
      return false;
    } finally {
      abortMapRef.current.delete(itemId);
      inFlightIdsRef.current.delete(itemId);
    }
  };

  /**
   * Controlled parallel upload worker pool:
   * Uploads queued, canceled, AND retryable failed files safely without overwhelming mobile 2G/3G.
   * Always resets isUploadingAll in `finally` so the Upload button never gets stuck.
   */
  const handleStartUpload = async () => {
    const runnableIds = queueRef.current
      .filter(
        (q) =>
          q.status === 'queued' ||
          q.status === 'canceled' ||
          (q.status === 'error' && !q.isValidationError)
      )
      .map((q) => q.localId);
    if (runnableIds.length === 0) return;

    setIsUploadingAll(true);
    let successCount = 0;
    try {
      let cursor = 0;
      const concurrency = Math.min(
        getAdaptiveTransferSettings().maxParallelUploads,
        runnableIds.length
      );

      const worker = async () => {
        while (cursor < runnableIds.length) {
          const idx = cursor;
          cursor += 1;
          const ok = await uploadSingleItem(runnableIds[idx]);
          if (ok) successCount += 1;
        }
      };

      await Promise.all(Array.from({ length: concurrency }, () => worker()));
    } finally {
      setIsUploadingAll(false);
    }

    if (successCount > 0) {
      onUploadComplete(successCount);
    }
  };

  const handleRetrySingle = async (item: UploadQueueItem) => {
    if (item.isValidationError || item.status === 'done') return;
    const ok = await uploadSingleItem(item.localId);
    if (ok) {
      onUploadComplete(1);
    }
  };

  const applyFolderToQueued = (newFolderId: string) => {
    setSelectedFolderId(newFolderId);
    setQueue((prev) =>
      prev.map((item) =>
        item.status === 'queued' ||
        item.status === 'canceled' ||
        (item.status === 'error' && !item.isValidationError)
          ? { ...item, folderId: newFolderId }
          : item
      )
    );
  };

  const queuedCount = queue.filter(
    (q) => q.status === 'queued' || q.status === 'canceled'
  ).length;
  const retryableErrorCount = queue.filter(
    (q) => q.status === 'error' && !q.isValidationError
  ).length;
  const actionableCount = queuedCount + retryableErrorCount;
  const activeCount = queue.filter(
    (q) => q.status === 'uploading' || q.status === 'retrying' || q.status === 'finalizing'
  ).length;
  const doneCount = queue.filter((q) => q.status === 'done').length;
  const busy = isUploadingAll || activeCount > 0;

  const getPrimaryActionLabel = (): string => {
    if (busy) return 'Uploading...';
    if (queuedCount > 0 && retryableErrorCount > 0) {
      return `Upload & Retry (${actionableCount})`;
    }
    if (retryableErrorCount > 0 && queuedCount === 0) {
      return `Retry Failed (${retryableErrorCount})`;
    }
    return `Upload${queuedCount > 0 ? ` (${queuedCount})` : ''}`;
  };

  const getStatusLabel = (item: UploadQueueItem): string => {
    switch (item.status) {
      case 'queued':
        return 'Ready';
      case 'uploading':
        return item.cloudResumeState?.completedIndices.size || item.resumableUploadId
          ? 'Uploading chunks'
          : 'Uploading';
      case 'retrying':
        return `Retrying (${item.attempt}/4)`;
      case 'finalizing':
        return 'Saving to vault';
      case 'done':
        return 'Uploaded';
      case 'canceled':
        return 'Paused';
      case 'error':
        return 'Failed';
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Quick Upload Documents"
    >
      <div className="flex max-h-[90vh] w-full max-w-xl flex-col rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1A2B]">
        {/* Header */}
        <div className="flex items-center justify-between gap-4 border-b border-slate-200 dark:border-slate-800 px-5 py-4">
          <div className="min-w-0">
            <h2 className="font-display text-lg font-bold text-[#0B192C] dark:text-white">
              Quick Upload
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {formatBytes(remainingBytes)} available · Up to 500 MB/file · Original format preserved
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close upload dialog"
            className="rounded-lg p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {isOffline && (
            <div className="flex items-center gap-2 rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/40 px-3.5 py-2.5 text-xs font-medium text-amber-800 dark:text-amber-200">
              <WifiOff className="h-4 w-4 shrink-0" />
              <span>
                You are offline. Uploads will pause safely and can resume once your internet reconnects.
              </span>
            </div>
          )}

          {/* Folder / Category Selector */}
          <div>
            <label
              htmlFor="upload-category-select"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
            >
              Folder / Category
            </label>
            <select
              id="upload-category-select"
              value={selectedFolderId}
              onChange={(e) => applyFolderToQueued(e.target.value)}
              disabled={busy}
              className="mt-1.5 w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#07101D] px-3.5 py-2.5 text-sm font-medium text-[#0B192C] dark:text-white focus:border-[#2563EB] focus:outline-none disabled:opacity-60"
            >
              {folders.map((folder) => (
                <option key={folder.id} value={folder.id}>
                  {folder.name}
                </option>
              ))}
            </select>
          </div>

          {/* Select Files & Drag-and-Drop Zone */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragging(false);
              if (e.dataTransfer.files?.length) {
                addFilesToQueue(e.dataTransfer.files);
              }
            }}
            onClick={() => fileInputRef.current?.click()}
            className={`flex flex-col items-center justify-center rounded-2xl border-2 border-dashed px-5 py-6 text-center transition cursor-pointer ${
              isDragging
                ? 'border-[#2563EB] bg-blue-50/70 dark:bg-blue-950/30'
                : 'border-slate-300 dark:border-slate-700 hover:border-[#0B192C] dark:hover:border-slate-500 bg-slate-50/60 dark:bg-[#07101D]/60'
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept={ACCEPT_FILE_INPUT}
              onChange={(e) => {
                if (e.target.files?.length) {
                  addFilesToQueue(e.target.files);
                  e.target.value = '';
                }
              }}
              className="hidden"
            />
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-white dark:bg-[#0E1A2B] border border-slate-200 dark:border-slate-700 text-[#0B192C] dark:text-white">
              <UploadCloud className="h-5 w-5" />
            </div>
            <p className="mt-2.5 text-sm font-semibold text-[#0B192C] dark:text-white">
              Select Files or Drag &amp; Drop
            </p>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              JPG, JPEG, PNG, WEBP, PDF, DOC, DOCX, MP4, WEBM, MOV · Resumable cloud upload
            </p>
          </div>

          {/* File Queue */}
          {queue.length > 0 && (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between text-xs font-semibold text-slate-600 dark:text-slate-300">
                <span>
                  Selected Files ({queue.length}) · {transferSettings.networkLabel}
                </span>
                {doneCount > 0 && (
                  <span className="text-emerald-600 dark:text-emerald-400 tabular-nums">
                    {doneCount} uploaded
                  </span>
                )}
              </div>

              <div className="divide-y divide-slate-200 dark:divide-slate-800 rounded-xl border border-slate-200 dark:border-slate-800">
                {queue.map((item) => {
                  const canEdit =
                    item.status === 'queued' ||
                    item.status === 'canceled' ||
                    (item.status === 'error' && !item.isValidationError);
                  const isActive =
                    item.status === 'uploading' ||
                    item.status === 'retrying' ||
                    item.status === 'finalizing';
                  const isImg = isImageExtension(item.extension);
                  const isVid = isVideoExtension(item.extension);
                  const speedText = formatSpeed(item.speedBytesPerSec);
                  const hasPartialProgress =
                    Boolean(item.cloudResumeState?.completedIndices.size) ||
                    Boolean(item.resumableUploadId);

                  return (
                    <div key={item.localId} className="p-3.5 space-y-2.5">
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-start gap-2.5 min-w-0 flex-1">
                          <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200">
                            {isImg ? (
                              <ImageIcon className="h-4 w-4" />
                            ) : isVid ? (
                              <Film className="h-4 w-4" />
                            ) : (
                              <FileText className="h-4 w-4" />
                            )}
                          </div>
                          <div className="min-w-0 flex-1">
                            {canEdit ? (
                              <div className="space-y-1.5">
                                <input
                                  type="text"
                                  value={item.customName}
                                  onChange={(e) =>
                                    updateItem(item.localId, { customName: e.target.value })
                                  }
                                  maxLength={VALIDATION_LIMITS.docNameMax}
                                  placeholder="Document name"
                                  aria-label="Document name"
                                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#07101D] px-2.5 py-1.5 text-sm font-medium text-[#0B192C] dark:text-white focus:border-[#2563EB] focus:outline-none"
                                />
                                <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                                  <span className="truncate font-mono tabular-nums">
                                    {(item.extension || 'FILE').toUpperCase()} ·{' '}
                                    {item.loadedBytes > 0 && item.status !== 'queued'
                                      ? `${formatBytes(item.loadedBytes)} / ${formatBytes(item.file.size)}`
                                      : formatBytes(item.file.size)}{' '}
                                    · {getStatusLabel(item)}
                                  </span>
                                  {!item.showNote && (
                                    <button
                                      type="button"
                                      onClick={() => updateItem(item.localId, { showNote: true })}
                                      className="font-medium text-[#2563EB] dark:text-blue-400 hover:underline cursor-pointer shrink-0"
                                    >
                                      + Add note
                                    </button>
                                  )}
                                </div>
                                {item.showNote && (
                                  <input
                                    type="text"
                                    value={item.description}
                                    onChange={(e) =>
                                      updateItem(item.localId, { description: e.target.value })
                                    }
                                    maxLength={VALIDATION_LIMITS.descriptionMax}
                                    placeholder="Optional note"
                                    aria-label="Optional note"
                                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#07101D] px-2.5 py-1.5 text-xs text-[#0B192C] dark:text-white focus:border-[#2563EB] focus:outline-none"
                                  />
                                )}
                              </div>
                            ) : (
                              <>
                                <p className="text-sm font-semibold text-[#0B192C] dark:text-white truncate">
                                  {item.customName}
                                </p>
                                <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                                  <span>{(item.extension || 'FILE').toUpperCase()}</span>
                                  <span aria-hidden="true">·</span>
                                  <span>
                                    {isActive || item.loadedBytes > 0
                                      ? `${formatBytes(item.loadedBytes)} / ${formatBytes(item.file.size)}`
                                      : formatBytes(item.file.size)}
                                  </span>
                                  <span aria-hidden="true">·</span>
                                  <span>{getStatusLabel(item)}</span>
                                  {speedText && isActive && (
                                    <>
                                      <span aria-hidden="true">·</span>
                                      <span className="text-[#2563EB] dark:text-blue-400 font-semibold">
                                        {speedText}
                                      </span>
                                    </>
                                  )}
                                </div>
                              </>
                            )}
                          </div>
                        </div>

                        {/* Item Actions */}
                        <div className="flex items-center gap-1.5 shrink-0">
                          {isActive && (
                            <button
                              type="button"
                              onClick={() => cancelItemUpload(item.localId)}
                              className="rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-rose-600 cursor-pointer"
                            >
                              Pause
                            </button>
                          )}
                          {(item.status === 'error' || item.status === 'canceled') &&
                            !item.isValidationError && (
                              <button
                                type="button"
                                onClick={() => void handleRetrySingle(item)}
                                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-xs font-semibold text-[#0B192C] dark:text-white hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                              >
                                <RefreshCw className="h-3 w-3" />
                                {hasPartialProgress ? 'Resume' : 'Retry'}
                              </button>
                            )}
                          {item.status === 'done' && (
                            <CheckCircle2 className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
                          )}
                          {!isActive && (
                            <button
                              type="button"
                              onClick={() => removeItem(item.localId)}
                              aria-label="Remove file from queue"
                              className="rounded-lg p-1.5 text-slate-400 hover:text-rose-600 cursor-pointer"
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Progress Bar */}
                      {(isActive || item.status === 'done' || item.progress > 0) && (
                        <div className="flex items-center gap-3">
                          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                            <div
                              className={`h-full transition-all duration-150 ${
                                item.status === 'done'
                                  ? 'bg-emerald-600 dark:bg-emerald-400'
                                  : item.status === 'error'
                                    ? 'bg-rose-500'
                                    : item.status === 'retrying'
                                      ? 'bg-amber-500'
                                      : 'bg-[#2563EB]'
                              }`}
                              style={{ width: `${item.progress}%` }}
                            />
                          </div>
                          <span className="font-mono text-xs text-slate-500 dark:text-slate-400 tabular-nums w-9 text-right">
                            {item.progress}%
                          </span>
                        </div>
                      )}

                      {item.error && (
                        <p className="flex items-start gap-1.5 text-xs font-medium text-rose-600 dark:text-rose-400">
                          <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                          <span>{item.error}</span>
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-3 border-t border-slate-200 dark:border-slate-800 px-5 py-4">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-slate-200 dark:border-slate-700 px-4 py-2 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/70 transition cursor-pointer"
          >
            {doneCount > 0 && actionableCount === 0 ? 'Done' : 'Close'}
          </button>

          <button
            type="button"
            onClick={() => void handleStartUpload()}
            disabled={busy || actionableCount === 0}
            className="inline-flex items-center gap-2 rounded-xl bg-[#0B192C] dark:bg-white px-5 py-2.5 text-sm font-semibold text-white dark:text-[#0B192C] hover:opacity-90 transition cursor-pointer whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {retryableErrorCount > 0 && queuedCount === 0 && !busy ? (
              <RefreshCw className="h-4 w-4" />
            ) : (
              <UploadCloud className="h-4 w-4" />
            )}
            <span>{getPrimaryActionLabel()}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
