import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  FileOutput,
  FileText,
  FolderInput,
  Maximize2,
  Minimize2,
  RefreshCw,
  RotateCw,
  Share2,
  Star,
  Trash2,
  UploadCloud,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { createSignedUrl } from '../lib/api.ts';
import {
  loadDocumentBinary,
  MAX_CLOUD_PERSISTED_FILE_BYTES,
  MissingVaultFileError,
} from '../lib/cloudFileStore.ts';
import {
  disposePdfDocument,
  loadPdfDocument,
  renderPdfPageToCanvas,
  type PdfDocumentProxy,
} from '../lib/documentConverter.ts';
import { replaceMissingDocumentFile } from '../lib/vaultService.ts';
import {
  ACCEPT_FILE_INPUT,
  formatBytes,
  formatTimestamp,
  isImageExtension,
  isPdfExtension,
  isVideoExtension,
  resolveDocumentExtension,
  VALIDATION_LIMITS,
  type VaultDocument,
  type VaultFolder,
} from '../types/vault.ts';

interface PreviewModalProps {
  document: VaultDocument | null;
  userId: string;
  folder: VaultFolder | undefined;
  onClose: () => void;
  onDownload: (doc: VaultDocument) => Promise<void>;
  onOpenDownloadOptions?: (doc: VaultDocument) => void;
  onDocumentRestored?: (newDocId: string) => void;
  onSaveMeta: (docId: string, name: string, description: string) => Promise<void>;
  onToggleFavorite: (doc: VaultDocument) => Promise<void>;
  onRequestMove: (doc: VaultDocument) => void;
  onRequestDelete: (doc: VaultDocument) => Promise<void>;
  onNotify: (title: string, variant?: 'success' | 'error' | 'info', description?: string) => void;
}

export const PreviewModal: React.FC<PreviewModalProps> = ({
  document: docItem,
  userId,
  folder,
  onClose,
  onDownload,
  onOpenDownloadOptions,
  onDocumentRestored,
  onSaveMeta,
  onToggleFavorite,
  onRequestMove,
  onRequestDelete,
  onNotify,
}) => {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [loadPercent, setLoadPercent] = useState(0);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isMissingFile, setIsMissingFile] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);

  // Native PDF.js multi-page viewer state (works reliably on mobile & desktop)
  const [pdfDoc, setPdfDoc] = useState<PdfDocumentProxy | null>(null);
  const [pdfNumPages, setPdfNumPages] = useState(0);
  const [pdfPage, setPdfPage] = useState(1);
  const [pdfRendering, setPdfRendering] = useState(false);
  const pdfCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const [editName, setEditName] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [savingMeta, setSavingMeta] = useState(false);

  const [shareOpen, setShareOpen] = useState(false);
  const [shareTtl, setShareTtl] = useState<number>(3600);
  const [shareLink, setShareLink] = useState<string | null>(null);
  const [shareExpiry, setShareExpiry] = useState<string | null>(null);
  const [generatingShare, setGeneratingShare] = useState(false);
  const [copiedShare, setCopiedShare] = useState(false);

  const [restoring, setRestoring] = useState(false);
  const [restorePercent, setRestorePercent] = useState(0);

  const viewerRef = useRef<HTMLDivElement | null>(null);
  const reuploadInputRef = useRef<HTMLInputElement | null>(null);

  const trueExt = docItem ? resolveDocumentExtension(docItem) : 'pdf';
  const isImg = isImageExtension(trueExt);
  const isPdf = isPdfExtension(trueExt);
  const isVid = isVideoExtension(trueExt);

  // Load document binary from durable Cloud Firestore (or server fallback)
  useEffect(() => {
    if (!docItem) {
      setObjectUrl(null);
      setPdfDoc(null);
      setPdfNumPages(0);
      setPdfPage(1);
      setLoadError(null);
      setIsMissingFile(false);
      setShareOpen(false);
      setShareLink(null);
      return;
    }

    setEditName(docItem.name);
    setEditDescription(docItem.description || '');
    setZoom(1);
    setRotation(0);
    setShareOpen(false);
    setShareLink(null);
    setShareExpiry(null);

    let cancelled = false;
    let createdBlobUrl: string | null = null;
    let activePdf: PdfDocumentProxy | null = null;
    const controller = new AbortController();

    setLoadingPreview(true);
    setLoadPercent(0);
    setLoadError(null);
    setIsMissingFile(false);
    setObjectUrl(null);
    setPdfDoc(null);
    setPdfNumPages(0);
    setPdfPage(1);

    const ext = resolveDocumentExtension(docItem);
    const largeVideo = isVideoExtension(ext) && docItem.fileSize > MAX_CLOUD_PERSISTED_FILE_BYTES;

    if (largeVideo) {
      createSignedUrl({
        storagePath: docItem.storagePath,
        filename: docItem.originalFilename,
        disposition: 'inline',
        expiresInSeconds: 600,
      })
        .then((res) => {
          if (!cancelled) {
            setObjectUrl(res.url);
          }
        })
        .catch((err) => {
          if (cancelled) return;
          const msg = err instanceof Error ? err.message : 'Unable to load video preview.';
          if (msg.toLowerCase().includes('not found') || msg.toLowerCase().includes('no longer')) {
            setIsMissingFile(true);
          }
          setLoadError(msg);
        })
        .finally(() => {
          if (!cancelled) setLoadingPreview(false);
        });
    } else {
      loadDocumentBinary({
        docItem,
        userId,
        signal: controller.signal,
        onProgress: (snap) => {
          if (!cancelled) setLoadPercent(snap.percent);
        },
      })
        .then(async (loaded) => {
          if (cancelled) return;

          if (isPdfExtension(loaded.fileExtension)) {
            const pdf = await loadPdfDocument(loaded.blob);
            if (cancelled) {
              disposePdfDocument(pdf);
              return;
            }
            activePdf = pdf;
            setPdfDoc(pdf);
            setPdfNumPages(pdf.numPages);
            setPdfPage(1);
          } else if (isImageExtension(loaded.fileExtension) || isVideoExtension(loaded.fileExtension)) {
            createdBlobUrl = URL.createObjectURL(loaded.blob);
            setObjectUrl(createdBlobUrl);
          }
        })
        .catch((err) => {
          if (cancelled) return;
          if (err instanceof DOMException && err.name === 'AbortError') return;
          if (err instanceof MissingVaultFileError) {
            setIsMissingFile(true);
            setLoadError(err.message);
          } else {
            setLoadError(err instanceof Error ? err.message : 'Unable to load preview.');
          }
        })
        .finally(() => {
          if (!cancelled) setLoadingPreview(false);
        });
    }

    return () => {
      cancelled = true;
      controller.abort();
      if (createdBlobUrl) {
        URL.revokeObjectURL(createdBlobUrl);
      }
      disposePdfDocument(activePdf);
    };
  }, [docItem?.id, docItem?.storagePath, userId, reloadNonce]);

  // Render active PDF page onto canvas cleanly whenever page or zoom changes
  useEffect(() => {
    if (!pdfDoc || !pdfCanvasRef.current) return;
    let cancelled = false;
    setPdfRendering(true);

    const containerWidth = viewerRef.current?.clientWidth || 720;
    const baseFitScale = Math.max(0.75, Math.min(1.5, (containerWidth - 48) / 620));
    const effectiveScale = +(baseFitScale * zoom).toFixed(2);

    renderPdfPageToCanvas(pdfDoc, pdfPage, pdfCanvasRef.current, effectiveScale)
      .catch(() => {
        // Ignore canceled renders during fast page switches
      })
      .finally(() => {
        if (!cancelled) setPdfRendering(false);
      });

    return () => {
      cancelled = true;
    };
  }, [pdfDoc, pdfPage, zoom]);

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  useEffect(() => {
    if (!docItem) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.fullscreenElement) {
        onClose();
      } else if (isPdf && pdfNumPages > 1) {
        if (e.key === 'ArrowRight') {
          setPdfPage((p) => Math.min(pdfNumPages, p + 1));
        } else if (e.key === 'ArrowLeft') {
          setPdfPage((p) => Math.max(1, p - 1));
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [docItem, onClose, isPdf, pdfNumPages]);

  if (!docItem) return null;

  const metaDirty =
    editName.trim() !== docItem.name || editDescription.trim() !== (docItem.description || '');

  const handleDownloadClick = async () => {
    if ((isImg || isPdf) && onOpenDownloadOptions) {
      onOpenDownloadOptions(docItem);
      return;
    }
    await onDownload(docItem);
  };

  const handleReuploadRestore = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !docItem) return;

    setRestoring(true);
    setRestorePercent(5);
    try {
      const newDocId = await replaceMissingDocumentFile({
        oldDoc: docItem,
        file,
        onProgress: (pct) => setRestorePercent(pct),
      });
      onNotify(
        'Document restored permanently',
        'success',
        'Saved to permanent cloud storage. Preview and download are now ready.'
      );
      onDocumentRestored?.(newDocId);
    } catch (err) {
      onNotify(
        'Could not restore file',
        'error',
        err instanceof Error ? err.message : 'Please try again.'
      );
    } finally {
      setRestoring(false);
      setRestorePercent(0);
    }
  };

  const handleGenerateShareLink = async () => {
    setGeneratingShare(true);
    setCopiedShare(false);
    try {
      const signed = await createSignedUrl({
        storagePath: docItem.storagePath,
        filename: docItem.name,
        disposition: 'inline',
        expiresInSeconds: shareTtl,
      });
      const fullUrl = `${window.location.origin}${signed.url}`;
      setShareLink(fullUrl);
      setShareExpiry(
        new Intl.DateTimeFormat('en-US', {
          month: 'short',
          day: 'numeric',
          hour: 'numeric',
          minute: '2-digit',
        }).format(new Date(signed.expiresAt))
      );
    } catch (err) {
      onNotify(
        'Could not generate share link',
        'error',
        err instanceof Error
          ? err.message
          : 'Temporary links require an active session copy. Download directly to share.'
      );
    } finally {
      setGeneratingShare(false);
    }
  };

  const handleCopyShareLink = async () => {
    if (!shareLink) return;
    try {
      await navigator.clipboard.writeText(shareLink);
      setCopiedShare(true);
      onNotify('Temporary link copied', 'success', `Expires ${shareExpiry || 'soon'}`);
      window.setTimeout(() => setCopiedShare(false), 2500);
    } catch {
      onNotify('Copy failed', 'error', 'Copy the link manually from the field.');
    }
  };

  const handleToggleFullscreen = async () => {
    if (!viewerRef.current) return;
    try {
      if (!document.fullscreenElement) {
        await viewerRef.current.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      // Fullscreen API unavailable in some embedded contexts
    }
  };

  const handleSaveMeta = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = editName.trim();
    if (!trimmed) {
      onNotify('Document name is required', 'error');
      return;
    }
    setSavingMeta(true);
    try {
      await onSaveMeta(docItem.id, trimmed, editDescription.trim());
    } finally {
      setSavingMeta(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={`Preview ${docItem.name}`}
    >
      <div className="flex h-full sm:h-[90vh] w-full max-w-6xl flex-col overflow-hidden sm:rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1A2B]">
        {/* Top Toolbar */}
        <div className="flex items-center justify-between gap-4 border-b border-slate-200 dark:border-slate-800 px-4 sm:px-6 h-14 shrink-0">
          <div className="min-w-0">
            <h2 className="truncate font-display text-sm sm:text-base font-bold text-[#0B192C] dark:text-white">
              {docItem.name}
            </h2>
            <p className="truncate text-xs text-slate-500 dark:text-slate-400">
              {folder?.name || 'Vault'} · {trueExt.toUpperCase()}
              {isPdf && pdfNumPages > 0 ? ` · ${pdfNumPages} ${pdfNumPages === 1 ? 'page' : 'pages'}` : ''} ·{' '}
              <span className="font-mono tabular-nums">{formatBytes(docItem.fileSize)}</span>
            </p>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {!docItem.deletedAt && (
              <button
                type="button"
                onClick={() => void onToggleFavorite(docItem)}
                aria-label={docItem.isFavorite ? 'Remove from favorites' : 'Add to favorites'}
                className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition cursor-pointer"
              >
                <Star
                  className={`h-4 w-4 ${
                    docItem.isFavorite ? 'fill-amber-400 text-amber-500' : ''
                  }`}
                />
              </button>
            )}
            <button
              type="button"
              onClick={() => setShareOpen((prev) => !prev)}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 px-3 text-xs font-semibold text-[#0B192C] dark:text-white hover:bg-slate-50 dark:hover:bg-slate-800 transition cursor-pointer whitespace-nowrap"
            >
              <Share2 className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Share</span>
            </button>
            <button
              type="button"
              onClick={() => void handleDownloadClick()}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#0B192C] dark:bg-white px-3.5 text-xs font-semibold text-white dark:text-[#0B192C] hover:opacity-90 transition cursor-pointer whitespace-nowrap"
            >
              <Download className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">
                {isImg || isPdf ? 'Download / Format' : `Download ${trueExt.toUpperCase()}`}
              </span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close document preview"
              className="inline-flex h-9 w-9 items-center justify-center rounded-xl text-slate-500 hover:text-[#0B192C] dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition cursor-pointer"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Main Split: Viewer Canvas + Inspector Sidebar */}
        <div className="flex flex-1 min-h-0 flex-col lg:flex-row overflow-y-auto lg:overflow-hidden">
          {/* Document Viewport */}
          <div
            ref={viewerRef}
            className="relative flex min-h-[380px] flex-1 flex-col bg-slate-100 dark:bg-[#07101D] overflow-hidden"
          >
            {/* Image Floating Controls */}
            {isImg && objectUrl && (
              <div className="absolute bottom-4 left-1/2 -translate-x-1/2 z-20 flex items-center gap-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1A2B] p-1 shadow-md">
                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.max(0.5, +(z - 0.25).toFixed(2)))}
                  aria-label="Zoom out"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <ZoomOut className="h-4 w-4" />
                </button>
                <span className="px-2 font-mono text-xs font-medium text-[#0B192C] dark:text-white tabular-nums">
                  {Math.round(zoom * 100)}%
                </span>
                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.min(3, +(z + 0.25).toFixed(2)))}
                  aria-label="Zoom in"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <ZoomIn className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setRotation((r) => (r + 90) % 360)}
                  aria-label="Rotate image"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <RotateCw className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => void handleToggleFullscreen()}
                  aria-label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen preview'}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  {isFullscreen ? (
                    <Minimize2 className="h-4 w-4" />
                  ) : (
                    <Maximize2 className="h-4 w-4" />
                  )}
                </button>
              </div>
            )}

            {/* PDF Multi-Page & Zoom Controls */}
            {isPdf && pdfDoc && (
              <div className="absolute bottom-4 left-1/2 -translate-x-1/2 z-20 flex items-center gap-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1A2B] p-1 shadow-md">
                {pdfNumPages > 1 && (
                  <>
                    <button
                      type="button"
                      disabled={pdfPage <= 1}
                      onClick={() => setPdfPage((p) => Math.max(1, p - 1))}
                      aria-label="Previous page"
                      className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-35"
                    >
                      <ChevronLeft className="h-4 w-4" />
                    </button>
                    <select
                      aria-label="Jump to PDF page"
                      value={pdfPage}
                      onChange={(e) => setPdfPage(Number(e.target.value))}
                      className="h-8 rounded-lg bg-slate-50 dark:bg-slate-800 px-2 font-mono text-xs font-semibold text-[#0B192C] dark:text-white focus:outline-none cursor-pointer"
                    >
                      {Array.from({ length: pdfNumPages }, (_, idx) => idx + 1).map((n) => (
                        <option key={n} value={n}>
                          {n} / {pdfNumPages}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={pdfPage >= pdfNumPages}
                      onClick={() => setPdfPage((p) => Math.min(pdfNumPages, p + 1))}
                      aria-label="Next page"
                      className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-35"
                    >
                      <ChevronRight className="h-4 w-4" />
                    </button>
                    <div className="mx-0.5 h-5 w-px bg-slate-200 dark:bg-slate-700" />
                  </>
                )}
                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.max(0.5, +(z - 0.25).toFixed(2)))}
                  aria-label="Zoom out PDF"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <ZoomOut className="h-4 w-4" />
                </button>
                <span className="px-1.5 font-mono text-xs font-medium text-[#0B192C] dark:text-white tabular-nums">
                  {Math.round(zoom * 100)}%
                </span>
                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.min(2.5, +(z + 0.25).toFixed(2)))}
                  aria-label="Zoom in PDF"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <ZoomIn className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => void handleToggleFullscreen()}
                  aria-label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen preview'}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  {isFullscreen ? (
                    <Minimize2 className="h-4 w-4" />
                  ) : (
                    <Maximize2 className="h-4 w-4" />
                  )}
                </button>
              </div>
            )}

            {loadingPreview ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8">
                <div className="h-8 w-8 animate-spin rounded-full border-2 border-slate-300 border-t-[#0B192C] dark:border-slate-700 dark:border-t-white" />
                <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  Loading document securely ({loadPercent}%)...
                </p>
              </div>
            ) : loadError ? (
              <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
                <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300">
                  <AlertTriangle className="h-6 w-6" />
                </div>
                <p className="mt-3 text-sm font-bold text-[#0B192C] dark:text-white">
                  {isMissingFile ? 'Older File Needs One-Time Re-upload' : 'Unable to Open Preview'}
                </p>
                <p className="mt-1 max-w-sm text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                  {loadError}
                </p>

                <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                  {isMissingFile ? (
                    <>
                      <input
                        ref={reuploadInputRef}
                        type="file"
                        accept={ACCEPT_FILE_INPUT}
                        className="hidden"
                        onChange={handleReuploadRestore}
                      />
                      <button
                        type="button"
                        disabled={restoring}
                        onClick={() => reuploadInputRef.current?.click()}
                        className="inline-flex items-center gap-2 rounded-xl bg-[#0B192C] dark:bg-white px-4 py-2.5 text-xs font-semibold text-white dark:text-[#0B192C] hover:opacity-90 cursor-pointer disabled:opacity-50"
                      >
                        <UploadCloud className="h-4 w-4" />
                        <span>
                          {restoring
                            ? `Saving permanently (${restorePercent}%)...`
                            : 'Re-upload & Save Permanently'}
                        </span>
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setReloadNonce((n) => n + 1)}
                      className="inline-flex items-center gap-2 rounded-xl bg-[#0B192C] dark:bg-white px-4 py-2 text-xs font-semibold text-white dark:text-[#0B192C] hover:opacity-90 cursor-pointer"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      <span>Retry Preview</span>
                    </button>
                  )}
                </div>
              </div>
            ) : isPdf && pdfDoc ? (
              <div className="flex flex-1 items-start justify-center overflow-auto p-4 sm:p-6 pb-20">
                <div className="relative rounded-lg bg-white shadow-md">
                  <canvas ref={pdfCanvasRef} className="block rounded-lg max-w-full" />
                  {pdfRendering && (
                    <div className="absolute inset-0 flex items-center justify-center bg-white/60 rounded-lg">
                      <div className="h-6 w-6 animate-spin rounded-full border-2 border-slate-300 border-t-[#0B192C]" />
                    </div>
                  )}
                </div>
              </div>
            ) : isImg && objectUrl ? (
              <div className="flex flex-1 items-center justify-center overflow-auto p-6 pb-20">
                <img
                  src={objectUrl}
                  alt={docItem.name}
                  decoding="async"
                  style={{
                    transform: `scale(${zoom}) rotate(${rotation}deg)`,
                    transition: 'transform 160ms ease-out',
                  }}
                  className="max-h-full max-w-full object-contain rounded-lg shadow-md"
                />
              </div>
            ) : isVid && objectUrl ? (
              <div className="flex flex-1 items-center justify-center bg-black p-4">
                <video
                  src={objectUrl}
                  controls
                  preload="metadata"
                  playsInline
                  className="max-h-full max-w-full rounded-lg"
                />
              </div>
            ) : (
              <div className="flex flex-1 flex-col items-center justify-center p-10 text-center">
                <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-white dark:bg-[#0E1A2B] border border-slate-200 dark:border-slate-700 text-[#0B192C] dark:text-white">
                  <FileText className="h-8 w-8" />
                </div>
                <h3 className="mt-4 font-display text-base font-bold text-[#0B192C] dark:text-white">
                  {docItem.originalFilename}
                </h3>
                <p className="mt-1 max-w-sm text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                  Word documents ({trueExt.toUpperCase()}) download directly in their original format
                  so they open cleanly in Microsoft Word, Google Docs, or LibreOffice.
                </p>
                <button
                  type="button"
                  onClick={() => void handleDownloadClick()}
                  className="mt-5 inline-flex items-center gap-2 rounded-xl bg-[#0B192C] dark:bg-white px-5 py-2.5 text-sm font-semibold text-white dark:text-[#0B192C] hover:opacity-90 transition cursor-pointer"
                >
                  <Download className="h-4 w-4" />
                  Download Original {trueExt.toUpperCase()}
                </button>
              </div>
            )}
          </div>

          {/* Right Metadata & Secure Share Inspector */}
          <aside className="w-full lg:w-80 xl:w-96 shrink-0 border-t lg:border-t-0 lg:border-l border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1A2B] overflow-y-auto p-5 space-y-6">
            {/* Secure Expiring Share Panel */}
            {shareOpen && (
              <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#07101D] p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-bold text-[#0B192C] dark:text-white">
                    Temporary Secure Share Link
                  </h3>
                  <button
                    type="button"
                    onClick={() => setShareOpen(false)}
                    aria-label="Close share panel"
                    className="text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                  Generates a cryptographically signed URL that expires automatically. Your private
                  vault remains inaccessible.
                </p>
                <div className="flex items-center gap-2">
                  <select
                    value={shareTtl}
                    onChange={(e) => setShareTtl(Number(e.target.value))}
                    className="flex-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0E1A2B] px-2.5 py-2 text-xs font-medium text-[#0B192C] dark:text-white focus:border-[#2563EB] focus:outline-none"
                  >
                    <option value={900}>Expires in 15 minutes</option>
                    <option value={3600}>Expires in 1 hour</option>
                    <option value={86400}>Expires in 24 hours</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => void handleGenerateShareLink()}
                    disabled={generatingShare}
                    className="rounded-lg bg-[#0B192C] dark:bg-white px-3 py-2 text-xs font-semibold text-white dark:text-[#0B192C] hover:opacity-90 transition cursor-pointer whitespace-nowrap disabled:opacity-50"
                  >
                    {generatingShare ? 'Creating...' : 'Create Link'}
                  </button>
                </div>

                {shareLink && (
                  <div className="space-y-2 pt-1">
                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        readOnly
                        value={shareLink}
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0E1A2B] px-2.5 py-1.5 font-mono text-[11px] text-slate-700 dark:text-slate-200"
                      />
                      <button
                        type="button"
                        onClick={() => void handleCopyShareLink()}
                        aria-label="Copy share link"
                        className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0E1A2B] text-[#0B192C] dark:text-white hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                      >
                        {copiedShare ? (
                          <Check className="h-3.5 w-3.5 text-emerald-600" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </div>
                    {shareExpiry && (
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        Link valid until {shareExpiry}
                      </p>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Metadata Form */}
            <form onSubmit={handleSaveMeta} className="space-y-4">
              <h3 className="text-xs font-bold text-[#0B192C] dark:text-white">
                Document Details
              </h3>

              <div>
                <label
                  htmlFor="preview-doc-name"
                  className="block text-xs font-medium text-slate-600 dark:text-slate-300"
                >
                  Document Name
                </label>
                <input
                  id="preview-doc-name"
                  type="text"
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  disabled={Boolean(docItem.deletedAt)}
                  maxLength={VALIDATION_LIMITS.docNameMax}
                  className="mt-1 w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#07101D] px-3 py-2 text-sm text-[#0B192C] dark:text-white focus:border-[#2563EB] focus:outline-none disabled:opacity-60"
                />
              </div>

              <div>
                <label
                  htmlFor="preview-doc-desc"
                  className="block text-xs font-medium text-slate-600 dark:text-slate-300"
                >
                  Description & Notes
                </label>
                <textarea
                  id="preview-doc-desc"
                  rows={3}
                  value={editDescription}
                  onChange={(e) => setEditDescription(e.target.value)}
                  disabled={Boolean(docItem.deletedAt)}
                  maxLength={VALIDATION_LIMITS.descriptionMax}
                  placeholder="Add issue date, ID number notes, or renewal reminders..."
                  className="mt-1 w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#07101D] px-3 py-2 text-sm text-[#0B192C] dark:text-white focus:border-[#2563EB] focus:outline-none disabled:opacity-60 resize-none"
                />
              </div>

              {!docItem.deletedAt && metaDirty && (
                <button
                  type="submit"
                  disabled={savingMeta}
                  className="w-full rounded-xl bg-[#0B192C] dark:bg-white py-2 text-xs font-semibold text-white dark:text-[#0B192C] hover:opacity-90 transition cursor-pointer disabled:opacity-50"
                >
                  {savingMeta ? 'Saving changes...' : 'Save Changes'}
                </button>
              )}
            </form>

            {/* File Properties */}
            <dl className="space-y-2.5 border-t border-slate-200 dark:border-slate-800 pt-4 text-xs">
              <div className="flex items-center justify-between gap-4">
                <dt className="text-slate-500 dark:text-slate-400">Original File</dt>
                <dd className="truncate font-medium text-[#0B192C] dark:text-slate-200 max-w-[180px]">
                  {docItem.originalFilename}
                </dd>
              </div>
              {isPdf && pdfNumPages > 0 && (
                <div className="flex items-center justify-between gap-4">
                  <dt className="text-slate-500 dark:text-slate-400">Total Pages</dt>
                  <dd className="font-mono font-medium text-[#0B192C] dark:text-slate-200 tabular-nums">
                    {pdfNumPages} {pdfNumPages === 1 ? 'page' : 'pages'}
                  </dd>
                </div>
              )}
              <div className="flex items-center justify-between gap-4">
                <dt className="text-slate-500 dark:text-slate-400">Folder</dt>
                <dd className="font-medium text-[#0B192C] dark:text-slate-200">
                  {folder?.name || 'Uncategorized'}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-4">
                <dt className="text-slate-500 dark:text-slate-400">Size</dt>
                <dd className="font-mono font-medium text-[#0B192C] dark:text-slate-200 tabular-nums">
                  {formatBytes(docItem.fileSize)}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-4">
                <dt className="text-slate-500 dark:text-slate-400">Uploaded</dt>
                <dd className="font-mono font-medium text-[#0B192C] dark:text-slate-200 tabular-nums">
                  {formatTimestamp(docItem.createdAt)}
                </dd>
              </div>
            </dl>

            {/* Quick Management & Format Download Actions */}
            <div className="space-y-2 border-t border-slate-200 dark:border-slate-800 pt-4">
              {(isImg || isPdf) && onOpenDownloadOptions && !isMissingFile && (
                <button
                  type="button"
                  disabled={loadingPreview}
                  onClick={() => onOpenDownloadOptions(docItem)}
                  className="flex w-full items-center justify-center gap-2 rounded-xl border border-slate-200 dark:border-slate-700 py-2.5 text-xs font-semibold text-[#0B192C] dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800/70 transition cursor-pointer disabled:opacity-50"
                >
                  <FileOutput className="h-4 w-4" />
                  {isPdf
                    ? 'Download as PDF / PNG / JPG (Pick Pages)'
                    : 'Download as Original / PNG / JPG / PDF'}
                </button>
              )}

              {!docItem.deletedAt && (
                <>
                  <button
                    type="button"
                    onClick={() => onRequestMove(docItem)}
                    className="flex w-full items-center justify-center gap-2 rounded-xl border border-slate-200 dark:border-slate-700 py-2.5 text-xs font-semibold text-[#0B192C] dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800/70 transition cursor-pointer"
                  >
                    <FolderInput className="h-4 w-4" />
                    Move to Another Folder
                  </button>
                  <button
                    type="button"
                    onClick={() => void onRequestDelete(docItem)}
                    className="flex w-full items-center justify-center gap-2 rounded-xl border border-rose-200 dark:border-rose-900/60 py-2.5 text-xs font-semibold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition cursor-pointer"
                  >
                    <Trash2 className="h-4 w-4" />
                    Move to Recycle Bin
                  </button>
                </>
              )}
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
};
