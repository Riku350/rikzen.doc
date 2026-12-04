import React, { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  FileText,
  Film,
  Image as ImageIcon,
  RefreshCw,
  Trash2,
  UploadCloud,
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
} from '../lib/cloudFileStore.ts';
import { createDocumentRecord } from '../lib/vaultService.ts';
import {
  ACCEPT_FILE_INPUT,
  ALLOWED_EXTENSIONS,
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
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const abortMapRef = useRef<Map<string, AbortController>>(new Map());
  const queueRef = useRef<UploadQueueItem[]>([]);
  queueRef.current = queue;

  const transferSettings = getAdaptiveTransferSettings();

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
      .filter((q) => q.status === 'queued' || q.status === 'uploading' || q.status === 'retrying')
      .reduce((sum, q) => sum + q.file.size, 0);

    const nextItems: UploadQueueItem[] = incoming.map((file) => {
      const ext = getFileExtension(file.name);
      const isSupported = ALLOWED_EXTENSIONS.includes(ext as AllowedExtension);
      const isTooLarge = file.size > MAX_FILE_SIZE_BYTES;
      const isEmpty = file.size === 0;
      const exceedsQuota = plannedBytes + file.size > remainingBytes;

      let status: UploadQueueItem['status'] = 'queued';
      let error: string | undefined;

      if (!isSupported) {
        status = 'error';
        error = 'Unsupported format. Use PDF, JPG, JPEG, PNG, WEBP, DOC, DOCX, MP4, WEBM, or MOV.';
      } else if (isEmpty) {
        status = 'error';
        error = 'This file is empty (0 bytes).';
      } else if (isTooLarge) {
        status = 'error';
        error = `File exceeds the ${formatBytes(MAX_FILE_SIZE_BYTES)} per-file limit.`;
      } else if (exceedsQuota) {
        status = 'error';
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
        error,
      };
    });

    setQueue((prev) => [...prev, ...nextItems]);
  };

  const updateItem = (localId: string, patch: Partial<UploadQueueItem>) => {
    setQueue((prev) => prev.map((item) => (item.localId === localId ? { ...item, ...patch } : item)));
  };

  const removeItem = (localId: string) => {
    const target = queueRef.current.find((i) => i.localId === localId);
    const ctrl = abortMapRef.current.get(localId);
    if (ctrl) {
      ctrl.abort();
      abortMapRef.current.delete(localId);
    }
    if (target?.resumableUploadId && target.status !== 'done') {
      void cancelResumableUpload(target.resumableUploadId);
    }
    setQueue((prev) => prev.filter((item) => item.localId !== localId));
  };

  const cancelItemUpload = (localId: string) => {
    const ctrl = abortMapRef.current.get(localId);
    if (ctrl) {
      ctrl.abort();
      abortMapRef.current.delete(localId);
    }
    updateItem(localId, {
      status: 'canceled',
      speedBytesPerSec: 0,
      error: 'Upload canceled. Click Retry to resume.',
    });
  };

  const uploadSingleItem = async (itemId: string): Promise<boolean> => {
    const current = queueRef.current.find((q) => q.localId === itemId);
    if (!current) return false;

    const targetFolderId = current.folderId || selectedFolderId;
    if (!targetFolderId) {
      updateItem(itemId, { status: 'error', error: 'Select a destination folder.' });
      return false;
    }

    const controller = new AbortController();
    abortMapRef.current.set(itemId, controller);
    updateItem(itemId, {
      status: 'uploading',
      error: undefined,
      speedBytesPerSec: 0,
    });

    const shouldPersistInCloud = current.file.size <= MAX_CLOUD_PERSISTED_FILE_BYTES;
    let serverLoaded = 0;
    let cloudLoaded = 0;
    let latestSpeed = 0;
    let latestAttempt = 1;
    let latestPhase: 'uploading' | 'retrying' | 'finalizing' = 'uploading';

    const reportCombinedProgress = () => {
      const totalWeight = shouldPersistInCloud ? current.file.size * 2 : current.file.size;
      const doneWeight = shouldPersistInCloud ? serverLoaded + cloudLoaded : serverLoaded;
      const pct = Math.min(99, Math.round((doneWeight / Math.max(1, totalWeight)) * 100));
      const shownLoaded = shouldPersistInCloud
        ? Math.min(current.file.size, Math.round((serverLoaded + cloudLoaded) / 2))
        : serverLoaded;
      updateItem(itemId, {
        progress: pct,
        loadedBytes: shownLoaded,
        speedBytesPerSec: latestSpeed,
        attempt: latestAttempt,
        status:
          latestPhase === 'retrying'
            ? 'retrying'
            : latestPhase === 'finalizing'
              ? 'finalizing'
              : 'uploading',
      });
    };

    try {
      const serverPromise = uploadFileSmart({
        file: current.file,
        folderId: targetFolderId,
        documentId: current.documentId,
        resumeUploadId: current.resumableUploadId,
        signal: controller.signal,
        onUploadIdCreated: (uploadId) => {
          updateItem(itemId, { resumableUploadId: uploadId });
        },
        onProgress: (snap) => {
          serverLoaded = snap.loadedBytes;
          latestSpeed = snap.speedBytesPerSec;
          latestAttempt = snap.attempt;
          latestPhase = snap.phase;
          reportCombinedProgress();
        },
      });

      const cloudPromise = shouldPersistInCloud
        ? persistFileToCloudChunks({
            documentId: current.documentId,
            userId: uid,
            file: current.file,
            signal: controller.signal,
            onProgress: (snap) => {
              cloudLoaded = snap.loadedBytes;
              reportCombinedProgress();
            },
          })
        : Promise.resolve(0);

      const [uploaded] = await Promise.all([serverPromise, cloudPromise]);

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

      // Cache locally for instant 0ms Preview / Download right after upload
      putBinaryInCache(
        current.documentId,
        uploaded.storagePath,
        current.file,
        uploaded.fileType,
        uploaded.fileExtension
      );

      abortMapRef.current.delete(itemId);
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
      abortMapRef.current.delete(itemId);
      if (shouldPersistInCloud) {
        void deleteDocumentCloudChunks(current.documentId, uid).catch(() => {});
      }
      if (err instanceof DOMException && err.name === 'AbortError') {
        updateItem(itemId, {
          status: 'canceled',
          speedBytesPerSec: 0,
          error: 'Upload canceled. Click Retry to resume.',
        });
        return false;
      }
      updateItem(itemId, {
        status: 'error',
        speedBytesPerSec: 0,
        error: err instanceof Error ? err.message : 'Upload interrupted. Click Retry to resume.',
      });
      return false;
    }
  };

  /**
   * Controlled parallel upload worker pool:
   * Uploads up to maxParallelUploads (1–3 depending on network speed) simultaneously
   * so multiple photos finish quickly without saturating mobile connections.
   */
  const handleStartUpload = async () => {
    const runnableIds = queueRef.current
      .filter((q) => q.status === 'queued' || q.status === 'canceled')
      .map((q) => q.localId);
    if (runnableIds.length === 0) return;

    setIsUploadingAll(true);
    let successCount = 0;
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
    setIsUploadingAll(false);

    if (successCount > 0) {
      onUploadComplete(successCount);
    }
  };

  const handleRetrySingle = async (item: UploadQueueItem) => {
    const ext = item.extension;
    if (
      !ALLOWED_EXTENSIONS.includes(ext as AllowedExtension) ||
      item.file.size > MAX_FILE_SIZE_BYTES ||
      item.file.size === 0
    ) {
      return;
    }
    const ok = await uploadSingleItem(item.localId);
    if (ok) {
      onUploadComplete(1);
    }
  };

  const applyFolderToQueued = (newFolderId: string) => {
    setSelectedFolderId(newFolderId);
    setQueue((prev) =>
      prev.map((item) => (item.status === 'queued' ? { ...item, folderId: newFolderId } : item))
    );
  };

  const queuedCount = queue.filter((q) => q.status === 'queued' || q.status === 'canceled').length;
  const doneCount = queue.filter((q) => q.status === 'done').length;

  const getStatusLabel = (item: UploadQueueItem): string => {
    switch (item.status) {
      case 'queued':
        return 'Ready';
      case 'uploading':
        return item.resumableUploadId ? 'Uploading chunks' : 'Uploading';
      case 'retrying':
        return `Retrying (${item.attempt}/4)`;
      case 'finalizing':
        return 'Saving to vault';
      case 'done':
        return 'Uploaded';
      case 'canceled':
        return 'Canceled';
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
              disabled={isUploadingAll}
              className="mt-1.5 w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#07101D] px-3.5 py-2.5 text-sm font-medium text-[#0B192C] dark:text-white focus:border-[#2563EB] focus:outline-none"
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
              JPG, JPEG, PNG, WEBP, PDF, DOC, DOCX, MP4, WEBM, MOV · Resumable upload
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
                  const canEdit = item.status === 'queued' || item.status === 'canceled';
                  const isActive =
                    item.status === 'uploading' ||
                    item.status === 'retrying' ||
                    item.status === 'finalizing';
                  const isImg = isImageExtension(item.extension);
                  const isVid = isVideoExtension(item.extension);
                  const speedText = formatSpeed(item.speedBytesPerSec);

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
                                    {(item.extension || 'FILE').toUpperCase()} · {formatBytes(item.file.size)} · {getStatusLabel(item)}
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
                              Cancel
                            </button>
                          )}
                          {(item.status === 'error' || item.status === 'canceled') &&
                            ALLOWED_EXTENSIONS.includes(item.extension as AllowedExtension) &&
                            item.file.size > 0 &&
                            item.file.size <= MAX_FILE_SIZE_BYTES && (
                              <button
                                type="button"
                                onClick={() => void handleRetrySingle(item)}
                                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-xs font-semibold text-[#0B192C] dark:text-white hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                              >
                                <RefreshCw className="h-3 w-3" />
                                {item.resumableUploadId ? 'Resume' : 'Retry'}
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
                        <p className="flex items-center gap-1.5 text-xs font-medium text-rose-600 dark:text-rose-400">
                          <XCircle className="h-3.5 w-3.5 shrink-0" />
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
            {doneCount > 0 && queuedCount === 0 ? 'Done' : 'Close'}
          </button>

          <button
            type="button"
            onClick={() => void handleStartUpload()}
            disabled={isUploadingAll || queuedCount === 0}
            className="inline-flex items-center gap-2 rounded-xl bg-[#0B192C] dark:bg-white px-5 py-2.5 text-sm font-semibold text-white dark:text-[#0B192C] hover:opacity-90 transition cursor-pointer whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <UploadCloud className="h-4 w-4" />
            <span>
              {isUploadingAll
                ? 'Uploading...'
                : `Upload${queuedCount > 0 ? ` (${queuedCount})` : ''}`}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
};
