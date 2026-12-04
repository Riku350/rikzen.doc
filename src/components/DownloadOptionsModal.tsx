import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  Check,
  Download,
  FileImage,
  FileText,
  Layers,
  RefreshCw,
  UploadCloud,
  X,
} from 'lucide-react';
import {
  loadDocumentBinary,
  MissingVaultFileError,
  triggerBlobDownload,
  type LoadedDocumentBinary,
} from '../lib/cloudFileStore.ts';
import {
  convertImageBlobAndDownload,
  disposePdfDocument,
  exportPdfPagesAsImages,
  formatPageSelectionSummary,
  loadPdfDocument,
  parsePageSelectionInput,
  renderPdfPageThumbnail,
  type PdfDocumentProxy,
} from '../lib/documentConverter.ts';
import { replaceMissingDocumentFile } from '../lib/vaultService.ts';
import {
  ACCEPT_FILE_INPUT,
  buildPreservedDownloadFilename,
  formatBytes,
  isImageExtension,
  isPdfExtension,
  resolveDocumentExtension,
  type VaultDocument,
} from '../types/vault.ts';

type DownloadFormatChoice = 'original' | 'png' | 'jpg' | 'pdf';

interface DownloadOptionsModalProps {
  document: VaultDocument | null;
  userId: string;
  onClose: () => void;
  onDocumentRestored?: (newDocId: string) => void;
  onNotify: (title: string, variant?: 'success' | 'error' | 'info', description?: string) => void;
}

export const DownloadOptionsModal: React.FC<DownloadOptionsModalProps> = ({
  document: docItem,
  userId,
  onClose,
  onDocumentRestored,
  onNotify,
}) => {
  const [loadedFile, setLoadedFile] = useState<LoadedDocumentBinary | null>(null);
  const [loadingFile, setLoadingFile] = useState(false);
  const [loadPercent, setLoadPercent] = useState(0);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isMissingFile, setIsMissingFile] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);

  const [formatChoice, setFormatChoice] = useState<DownloadFormatChoice>('original');

  // PDF multi-page selection state
  const [pdfDoc, setPdfDoc] = useState<PdfDocumentProxy | null>(null);
  const [parsingPdf, setParsingPdf] = useState(false);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [totalPages, setTotalPages] = useState(0);
  const [selectedPages, setSelectedPages] = useState<number[]>([]);
  const [rangeInput, setRangeInput] = useState('');
  const [thumbnails, setThumbnails] = useState<Record<number, string>>({});
  const [qualityScale, setQualityScale] = useState<number>(2.0);
  const [multiPageDelivery, setMultiPageDelivery] = useState<'zip' | 'individual'>('zip');

  // Export & recovery state
  const [exporting, setExporting] = useState(false);
  const [exportStatus, setExportStatus] = useState<string>('');
  const [restoring, setRestoring] = useState(false);
  const [restorePercent, setRestorePercent] = useState(0);
  const reuploadInputRef = useRef<HTMLInputElement | null>(null);

  const trueExt = docItem ? resolveDocumentExtension(docItem) : 'pdf';
  const isPdf = isPdfExtension(trueExt);
  const isImg = isImageExtension(trueExt);

  // Load original document binary from permanent Cloud Firestore (or server fallback)
  useEffect(() => {
    if (!docItem) return;
    let active = true;
    const controller = new AbortController();

    setLoadedFile(null);
    setLoadingFile(true);
    setLoadPercent(0);
    setLoadError(null);
    setIsMissingFile(false);
    setFormatChoice('original');
    setPdfDoc(null);
    setTotalPages(0);
    setSelectedPages([]);
    setRangeInput('');
    setThumbnails({});
    setPdfError(null);

    loadDocumentBinary({
      docItem,
      userId,
      signal: controller.signal,
      onProgress: (snap) => {
        if (active) setLoadPercent(snap.percent);
      },
    })
      .then((res) => {
        if (active) {
          setLoadedFile(res);
        }
      })
      .catch((err) => {
        if (!active) return;
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (err instanceof MissingVaultFileError) {
          setIsMissingFile(true);
          setLoadError(err.message);
        } else {
          setLoadError(err instanceof Error ? err.message : 'Unable to load document for download.');
        }
      })
      .finally(() => {
        if (active) setLoadingFile(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [docItem?.id, docItem?.storagePath, userId, reloadNonce]);

  // Parse PDF pages & generate miniature page thumbnails when this document is a PDF
  useEffect(() => {
    if (!loadedFile || !isPdf) return;
    let cancelled = false;
    let proxyRef: PdfDocumentProxy | null = null;

    setParsingPdf(true);
    setPdfError(null);

    loadPdfDocument(loadedFile.blob)
      .then(async (pdf) => {
        if (cancelled) {
          disposePdfDocument(pdf);
          return;
        }
        proxyRef = pdf;
        setPdfDoc(pdf);
        setTotalPages(pdf.numPages);
        const allPages = Array.from({ length: pdf.numPages }, (_, idx) => idx + 1);
        setSelectedPages(allPages);
        setRangeInput(pdf.numPages === 1 ? '1' : `1-${pdf.numPages}`);
        setParsingPdf(false);

        // Render page thumbnails lazily in small batches so mobile stays responsive
        const maxThumbs = Math.min(pdf.numPages, 40);
        for (let pageNum = 1; pageNum <= maxThumbs; pageNum += 1) {
          if (cancelled) break;
          try {
            const url = await renderPdfPageThumbnail(pdf, pageNum, 150);
            if (!cancelled && url) {
              setThumbnails((prev) => ({ ...prev, [pageNum]: url }));
            }
          } catch {
            // Skip thumbnail on error without interrupting selection
          }
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setParsingPdf(false);
          setPdfError(
            err instanceof Error ? err.message : 'Could not inspect PDF pages for image conversion.'
          );
        }
      });

    return () => {
      cancelled = true;
      disposePdfDocument(proxyRef);
    };
  }, [loadedFile, isPdf]);

  useEffect(() => {
    if (!docItem) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !exporting && !restoring) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [docItem, exporting, restoring, onClose]);

  const pageList = useMemo(
    () => Array.from({ length: totalPages }, (_, i) => i + 1),
    [totalPages]
  );

  if (!docItem) return null;

  const togglePage = (pageNum: number) => {
    setSelectedPages((prev) => {
      const next = prev.includes(pageNum)
        ? prev.filter((p) => p !== pageNum)
        : [...prev, pageNum].sort((a, b) => a - b);
      setRangeInput(formatPageSelectionSummary(next));
      return next;
    });
  };

  const selectAllPages = () => {
    const all = Array.from({ length: totalPages }, (_, i) => i + 1);
    setSelectedPages(all);
    setRangeInput(totalPages <= 1 ? '1' : `1-${totalPages}`);
  };

  const selectFirstPageOnly = () => {
    if (totalPages < 1) return;
    setSelectedPages([1]);
    setRangeInput('1');
  };

  const clearSelectedPages = () => {
    setSelectedPages([]);
    setRangeInput('');
  };

  const handleRangeChange = (value: string) => {
    setRangeInput(value);
    if (totalPages > 0) {
      const parsed = parsePageSelectionInput(value, totalPages);
      setSelectedPages(parsed);
    }
  };

  const handleExecuteDownload = async () => {
    if (!loadedFile) return;

    setExporting(true);
    setExportStatus('Preparing download...');

    try {
      // 1. Original format — always untouched original bytes & exact original extension
      if (formatChoice === 'original') {
        const finalName = buildPreservedDownloadFilename(
          docItem.name,
          docItem.originalFilename,
          loadedFile.fileExtension
        );
        triggerBlobDownload(loadedFile.blob, finalName);
        onNotify(`Downloaded original ${loadedFile.fileExtension.toUpperCase()}`, 'success', finalName);
        onClose();
        return;
      }

      // 2. Image -> PNG / JPG / PDF
      if (isImg) {
        setExportStatus(`Converting image to ${formatChoice.toUpperCase()}...`);
        const res = await convertImageBlobAndDownload({
          sourceBlob: loadedFile.blob,
          baseName: docItem.name,
          targetFormat: formatChoice,
        });
        onNotify(
          `Downloaded as ${formatChoice.toUpperCase()}`,
          'success',
          `${res.downloadedName} (original ${trueExt.toUpperCase()} remains unchanged)`
        );
        onClose();
        return;
      }

      // 3. PDF -> PNG or JPG with chosen page numbers (single page or all/specific pages)
      if (isPdf && (formatChoice === 'png' || formatChoice === 'jpg')) {
        if (!pdfDoc) {
          throw new Error('PDF is still loading. Please wait a moment and try again.');
        }
        if (selectedPages.length === 0) {
          throw new Error('Please select at least one page to download.');
        }

        const res = await exportPdfPagesAsImages({
          pdf: pdfDoc,
          baseName: docItem.name,
          format: formatChoice,
          pageNumbers: selectedPages,
          scale: qualityScale,
          delivery: multiPageDelivery,
          onProgress: (current, total, pageNumber) => {
            setExportStatus(`Rendering page ${pageNumber} (${current}/${total})...`);
          },
        });

        onNotify(
          res.pageCount === 1
            ? `Downloaded Page ${selectedPages[0]} as ${formatChoice.toUpperCase()}`
            : `Downloaded ${res.pageCount} pages as ${formatChoice.toUpperCase()}`,
          'success',
          res.downloadedName
        );
        onClose();
      }
    } catch (err) {
      onNotify(
        'Download failed',
        'error',
        err instanceof Error ? err.message : 'Please try again.'
      );
    } finally {
      setExporting(false);
      setExportStatus('');
    }
  };

  const handleReuploadFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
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
        'Saved to permanent cloud storage. You can now view and download anytime.'
      );
      onDocumentRestored?.(newDocId);
      onClose();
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

  const getPrimaryButtonLabel = () => {
    if (exporting) return exportStatus || 'Preparing...';
    if (formatChoice === 'original') {
      return `Download Original ${trueExt.toUpperCase()}`;
    }
    if (isImg) {
      return `Download as ${formatChoice.toUpperCase()}`;
    }
    if (isPdf && (formatChoice === 'png' || formatChoice === 'jpg')) {
      if (selectedPages.length === 0) return 'Select at least 1 page';
      if (selectedPages.length === 1) {
        return `Download Page ${selectedPages[0]} as ${formatChoice.toUpperCase()}`;
      }
      const modeTag = multiPageDelivery === 'zip' ? ' (ZIP)' : ' (Separate Files)';
      if (selectedPages.length === totalPages) {
        return `Download All ${totalPages} Pages as ${formatChoice.toUpperCase()}${modeTag}`;
      }
      return `Download ${selectedPages.length} Pages as ${formatChoice.toUpperCase()}${modeTag}`;
    }
    return 'Download';
  };

  const canDownload =
    Boolean(loadedFile) &&
    !loadingFile &&
    !exporting &&
    !(isPdf && (formatChoice === 'png' || formatChoice === 'jpg') && (parsingPdf || selectedPages.length === 0));

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/65 p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="download-options-title"
    >
      <div className="flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-t-2xl sm:rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1A2B] shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 px-5 py-4 shrink-0">
          <div className="min-w-0">
            <h2
              id="download-options-title"
              className="truncate font-display text-base font-bold text-[#0B192C] dark:text-white"
            >
              Download Options
            </h2>
            <p className="truncate text-xs text-slate-500 dark:text-slate-400">
              {docItem.name} · Original {trueExt.toUpperCase()} ·{' '}
              <span className="font-mono tabular-nums">{formatBytes(docItem.fileSize)}</span>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={exporting || restoring}
            aria-label="Close download options"
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-[#0B192C] dark:hover:text-white cursor-pointer disabled:opacity-40"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {loadingFile ? (
            <div className="flex flex-col items-center justify-center gap-3 py-10">
              <div className="h-8 w-8 animate-spin rounded-full border-2 border-slate-300 border-t-[#0B192C] dark:border-slate-700 dark:border-t-white" />
              <p className="text-xs font-medium text-slate-600 dark:text-slate-300">
                Loading your document from secure cloud vault ({loadPercent}%)...
              </p>
              <div className="h-1.5 w-48 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                <div
                  className="h-full rounded-full bg-[#0B192C] dark:bg-blue-400 transition-all duration-150"
                  style={{ width: `${Math.max(10, loadPercent)}%` }}
                />
              </div>
            </div>
          ) : loadError ? (
            <div className="rounded-2xl border border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/30 p-5 text-center space-y-3">
              <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl bg-amber-100 dark:bg-amber-900/50 text-amber-700 dark:text-amber-300">
                <AlertTriangle className="h-5 w-5" />
              </div>
              <div className="space-y-1">
                <p className="text-sm font-bold text-[#0B192C] dark:text-white">
                  {isMissingFile ? 'Older File Needs One-Time Re-upload' : 'Could Not Load Document'}
                </p>
                <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed max-w-md mx-auto">
                  {loadError}
                </p>
              </div>

              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                {isMissingFile ? (
                  <>
                    <input
                      ref={reuploadInputRef}
                      type="file"
                      accept={ACCEPT_FILE_INPUT}
                      className="hidden"
                      onChange={handleReuploadFile}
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
                    <span>Retry</span>
                  </button>
                )}
              </div>
            </div>
          ) : (
            <>
              {/* Step 1: Choose Format */}
              <div className="space-y-2">
                <p className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Choose Download Format
                </p>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  {/* Original Format Option */}
                  <button
                    type="button"
                    onClick={() => setFormatChoice('original')}
                    className={`flex items-center gap-3 rounded-xl border p-3 text-left transition cursor-pointer ${
                      formatChoice === 'original'
                        ? 'border-[#0B192C] dark:border-blue-400 bg-slate-50 dark:bg-[#13233A] ring-1 ring-[#0B192C] dark:ring-blue-400'
                        : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800/50'
                    }`}
                  >
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#0B192C] dark:bg-white text-white dark:text-[#0B192C]">
                      <Download className="h-4 w-4" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-[#0B192C] dark:text-white">
                        Original {trueExt.toUpperCase()}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        Exact uploaded file
                      </p>
                    </div>
                  </button>

                  {/* PNG Option (shown for PDFs and non-PNG images) */}
                  {(isPdf || (isImg && trueExt !== 'png')) && (
                    <button
                      type="button"
                      onClick={() => setFormatChoice('png')}
                      className={`flex items-center gap-3 rounded-xl border p-3 text-left transition cursor-pointer ${
                        formatChoice === 'png'
                          ? 'border-[#0B192C] dark:border-blue-400 bg-slate-50 dark:bg-[#13233A] ring-1 ring-[#0B192C] dark:ring-blue-400'
                          : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800/50'
                      }`}
                    >
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300">
                        <FileImage className="h-4 w-4" />
                      </div>
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-[#0B192C] dark:text-white">
                          PNG Image
                        </p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                          {isPdf ? 'Pick pages or all' : 'Lossless .png'}
                        </p>
                      </div>
                    </button>
                  )}

                  {/* JPG Option (shown for PDFs and non-JPG images) */}
                  {(isPdf || (isImg && trueExt !== 'jpg' && trueExt !== 'jpeg')) && (
                    <button
                      type="button"
                      onClick={() => setFormatChoice('jpg')}
                      className={`flex items-center gap-3 rounded-xl border p-3 text-left transition cursor-pointer ${
                        formatChoice === 'jpg'
                          ? 'border-[#0B192C] dark:border-blue-400 bg-slate-50 dark:bg-[#13233A] ring-1 ring-[#0B192C] dark:ring-blue-400'
                          : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800/50'
                      }`}
                    >
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300">
                        <FileImage className="h-4 w-4" />
                      </div>
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-[#0B192C] dark:text-white">
                          JPG Image
                        </p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                          {isPdf ? 'Pick pages or all' : 'Compact .jpg'}
                        </p>
                      </div>
                    </button>
                  )}

                  {/* PDF Option (shown for Image files) */}
                  {isImg && (
                    <button
                      type="button"
                      onClick={() => setFormatChoice('pdf')}
                      className={`flex items-center gap-3 rounded-xl border p-3 text-left transition cursor-pointer ${
                        formatChoice === 'pdf'
                          ? 'border-[#0B192C] dark:border-blue-400 bg-slate-50 dark:bg-[#13233A] ring-1 ring-[#0B192C] dark:ring-blue-400'
                          : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800/50'
                      }`}
                    >
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300">
                        <FileText className="h-4 w-4" />
                      </div>
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-[#0B192C] dark:text-white">
                          PDF Document
                        </p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                          Convert copy to .pdf
                        </p>
                      </div>
                    </button>
                  )}
                </div>
              </div>

              {/* Step 2: PDF Page Picker (shown whenever user converts PDF -> PNG or JPG) */}
              {isPdf && (formatChoice === 'png' || formatChoice === 'jpg') && (
                <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#07101D] p-4 space-y-4">
                  {parsingPdf ? (
                    <div className="flex items-center justify-center gap-2 py-6 text-xs text-slate-500 dark:text-slate-400">
                      <div className="h-4 w-4 animate-spin rounded-full border-2 border-slate-300 border-t-[#0B192C] dark:border-slate-600 dark:border-t-white" />
                      <span>Inspecting PDF pages...</span>
                    </div>
                  ) : pdfError ? (
                    <p className="text-xs font-medium text-rose-600 dark:text-rose-400">{pdfError}</p>
                  ) : (
                    <>
                      {/* Page Count & Quick Selection Bar */}
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <Layers className="h-4 w-4 text-[#0B192C] dark:text-blue-400" />
                          <span className="text-xs font-bold text-[#0B192C] dark:text-white">
                            {totalPages === 1
                              ? '1 Page Detected'
                              : `${totalPages} Pages Detected — Choose Pages`}
                          </span>
                          <span className="rounded-md bg-slate-200/80 dark:bg-slate-800 px-2 py-0.5 font-mono text-[11px] font-semibold text-slate-700 dark:text-slate-300 tabular-nums">
                            {selectedPages.length}/{totalPages} selected
                          </span>
                        </div>

                        {totalPages > 1 && (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={selectAllPages}
                              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1A2B] px-2.5 py-1 text-[11px] font-semibold text-[#0B192C] dark:text-white hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                            >
                              All Pages (1–{totalPages})
                            </button>
                            <button
                              type="button"
                              onClick={selectFirstPageOnly}
                              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1A2B] px-2.5 py-1 text-[11px] font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                            >
                              Page 1 Only
                            </button>
                            <button
                              type="button"
                              onClick={clearSelectedPages}
                              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1A2B] px-2.5 py-1 text-[11px] font-semibold text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                            >
                              Clear
                            </button>
                          </div>
                        )}
                      </div>

                      {/* Page Range Text Input (synced with clickable page cards) */}
                      {totalPages > 1 && (
                        <div>
                          <label
                            htmlFor="pdf-page-range-input"
                            className="block text-[11px] font-medium text-slate-600 dark:text-slate-300"
                          >
                            Type specific pages or ranges (e.g. <span className="font-mono">1, 3, 5</span> or{' '}
                            <span className="font-mono">2-4</span>) or tap pages below:
                          </label>
                          <input
                            id="pdf-page-range-input"
                            type="text"
                            value={rangeInput}
                            onChange={(e) => handleRangeChange(e.target.value)}
                            placeholder={`1-${totalPages}`}
                            className="mt-1.5 w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0E1A2B] px-3 py-2 font-mono text-xs text-[#0B192C] dark:text-white focus:border-[#2563EB] focus:outline-none"
                          />
                        </div>
                      )}

                      {/* Visual Page Thumbnail Grid */}
                      <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 gap-2.5 max-h-60 overflow-y-auto pr-1">
                        {pageList.map((pageNum) => {
                          const isSelected = selectedPages.includes(pageNum);
                          const thumb = thumbnails[pageNum];
                          return (
                            <button
                              key={pageNum}
                              type="button"
                              onClick={() => togglePage(pageNum)}
                              className={`group relative flex flex-col overflow-hidden rounded-xl border text-left transition cursor-pointer ${
                                isSelected
                                  ? 'border-[#0B192C] dark:border-blue-400 ring-2 ring-[#0B192C]/20 dark:ring-blue-400/30 bg-white dark:bg-[#13233A]'
                                  : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1A2B] opacity-70 hover:opacity-100'
                              }`}
                            >
                              <div className="relative aspect-[3/4] w-full bg-slate-100 dark:bg-slate-900 flex items-center justify-center overflow-hidden">
                                {thumb ? (
                                  <img
                                    src={thumb}
                                    alt={`Page ${pageNum}`}
                                    className="h-full w-full object-contain bg-white"
                                  />
                                ) : (
                                  <span className="font-mono text-xs text-slate-400">
                                    P{pageNum}
                                  </span>
                                )}
                                <span
                                  className={`absolute top-1.5 right-1.5 flex h-5 w-5 items-center justify-center rounded-md border text-[10px] ${
                                    isSelected
                                      ? 'border-[#0B192C] bg-[#0B192C] text-white dark:border-blue-400 dark:bg-blue-500'
                                      : 'border-slate-300 bg-white/90 text-transparent dark:border-slate-600 dark:bg-slate-800/90'
                                  }`}
                                >
                                  <Check className="h-3 w-3" />
                                </span>
                              </div>
                              <div className="px-2 py-1.5 text-center">
                                <span className="text-[11px] font-semibold text-[#0B192C] dark:text-slate-100">
                                  Page {pageNum}
                                </span>
                              </div>
                            </button>
                          );
                        })}
                      </div>

                      {/* Quality & Multi-page Delivery Options */}
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1 border-t border-slate-200/80 dark:border-slate-800">
                        <div>
                          <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                            Image Quality
                          </label>
                          <div className="grid grid-cols-2 gap-1.5">
                            <button
                              type="button"
                              onClick={() => setQualityScale(1.75)}
                              className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold cursor-pointer ${
                                qualityScale === 1.75
                                  ? 'border-[#0B192C] bg-[#0B192C] text-white dark:border-white dark:bg-white dark:text-[#0B192C]'
                                  : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1A2B] text-slate-600 dark:text-slate-300'
                              }`}
                            >
                              Standard HD
                            </button>
                            <button
                              type="button"
                              onClick={() => setQualityScale(2.25)}
                              className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold cursor-pointer ${
                                qualityScale === 2.25
                                  ? 'border-[#0B192C] bg-[#0B192C] text-white dark:border-white dark:bg-white dark:text-[#0B192C]'
                                  : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1A2B] text-slate-600 dark:text-slate-300'
                              }`}
                            >
                              High Print
                            </button>
                          </div>
                        </div>

                        {selectedPages.length > 1 && (
                          <div>
                            <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                              Multi-Page Download Mode
                            </label>
                            <div className="grid grid-cols-2 gap-1.5">
                              <button
                                type="button"
                                onClick={() => setMultiPageDelivery('zip')}
                                className={`inline-flex items-center justify-center gap-1 rounded-lg border px-2 py-1.5 text-[11px] font-semibold cursor-pointer ${
                                  multiPageDelivery === 'zip'
                                    ? 'border-[#0B192C] bg-[#0B192C] text-white dark:border-white dark:bg-white dark:text-[#0B192C]'
                                    : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1A2B] text-slate-600 dark:text-slate-300'
                                }`}
                              >
                                <Archive className="h-3 w-3" />
                                <span>Single ZIP</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => setMultiPageDelivery('individual')}
                                className={`rounded-lg border px-2 py-1.5 text-[11px] font-semibold cursor-pointer ${
                                  multiPageDelivery === 'individual'
                                    ? 'border-[#0B192C] bg-[#0B192C] text-white dark:border-white dark:bg-white dark:text-[#0B192C]'
                                    : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1A2B] text-slate-600 dark:text-slate-300'
                                }`}
                              >
                                Separate Files
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    </>
                  )}
                </div>
              )}

              {/* Helpful clarity note */}
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Your original <span className="font-semibold uppercase">{trueExt}</span> file in the
                vault is never modified or compressed.
              </p>
            </>
          )}
        </div>

        {/* Footer Actions */}
        {!loadError && (
          <div className="flex items-center justify-end gap-2.5 border-t border-slate-200 dark:border-slate-800 px-5 py-3.5 shrink-0 bg-white dark:bg-[#0E1A2B]">
            <button
              type="button"
              onClick={onClose}
              disabled={exporting}
              className="rounded-xl border border-slate-200 dark:border-slate-700 px-4 py-2.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-40"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={!canDownload}
              onClick={() => void handleExecuteDownload()}
              className="inline-flex items-center gap-2 rounded-xl bg-[#0B192C] dark:bg-white px-5 py-2.5 text-xs font-semibold text-white dark:text-[#0B192C] hover:opacity-90 transition cursor-pointer disabled:opacity-45"
            >
              <Download className="h-4 w-4 shrink-0" />
              <span>{getPrimaryButtonLabel()}</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
