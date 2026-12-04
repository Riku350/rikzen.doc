import { zipSync } from 'fflate';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { triggerBlobDownload } from './cloudFileStore.ts';
import { buildPdfFromImageBlob } from './imageToPdf.ts';
import { stripExtension } from '../types/vault.ts';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export type PdfDocumentProxy = pdfjsLib.PDFDocumentProxy;

/**
 * Loads a PDF Blob directly into PDF.js from memory (works identically on mobile & desktop,
 * immune to iframe blocking, CORS, or mobile Safari/Chrome PDF iframe bugs).
 */
export async function loadPdfDocument(blob: Blob): Promise<PdfDocumentProxy> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const task = pdfjsLib.getDocument({
    data: bytes,
    useSystemFonts: true,
  });
  return task.promise;
}

export function disposePdfDocument(pdf: PdfDocumentProxy | null): void {
  if (!pdf) return;
  try {
    void pdf.cleanup();
    const maybeDestroy = (pdf as unknown as { destroy?: () => Promise<void> }).destroy;
    if (typeof maybeDestroy === 'function') {
      void maybeDestroy.call(pdf);
    }
  } catch {
    // Ignore cleanup errors during unmount
  }
}

/**
 * Renders a specific 1-based PDF page cleanly onto an HTMLCanvasElement.
 */
export async function renderPdfPageToCanvas(
  pdf: PdfDocumentProxy,
  pageNumber: number,
  canvas: HTMLCanvasElement,
  scale = 1.5
): Promise<{ width: number; height: number }> {
  const page = await pdf.getPage(pageNumber);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const viewport = page.getViewport({ scale });
  const outputViewport = page.getViewport({ scale: scale * dpr });

  canvas.width = Math.max(1, Math.floor(outputViewport.width));
  canvas.height = Math.max(1, Math.floor(outputViewport.height));
  canvas.style.width = `${Math.floor(viewport.width)}px`;
  canvas.style.height = `${Math.floor(viewport.height)}px`;

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Could not initialize canvas for PDF rendering.');
  }

  ctx.save();
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.restore();

  const renderTask = page.render({
    canvas,
    canvasContext: ctx,
    viewport: outputViewport,
  });
  await renderTask.promise;

  return { width: Math.floor(viewport.width), height: Math.floor(viewport.height) };
}

/**
 * Renders a lightweight miniature thumbnail data URL for the PDF page selector grid.
 */
export async function renderPdfPageThumbnail(
  pdf: PdfDocumentProxy,
  pageNumber: number,
  targetWidth = 170
): Promise<string> {
  const page = await pdf.getPage(pageNumber);
  const baseViewport = page.getViewport({ scale: 1 });
  const scale = Math.max(0.2, Math.min(1.2, targetWidth / Math.max(1, baseViewport.width)));
  const viewport = page.getViewport({ scale });

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.floor(viewport.width));
  canvas.height = Math.max(1, Math.floor(viewport.height));
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  await page.render({
    canvas,
    canvasContext: ctx,
    viewport,
  }).promise;

  const dataUrl = canvas.toDataURL('image/jpeg', 0.72);
  canvas.width = 0;
  canvas.height = 0;
  return dataUrl;
}

/**
 * Renders a single 1-based PDF page into a crisp PNG or JPG Blob.
 */
export async function renderPdfPageToImageBlob(
  pdf: PdfDocumentProxy,
  pageNumber: number,
  format: 'png' | 'jpg',
  scale = 2.0
): Promise<Blob> {
  const page = await pdf.getPage(pageNumber);
  const baseViewport = page.getViewport({ scale: 1 });
  // Cap maximum dimension at 3200px so mobile browsers never run out of canvas memory
  const maxDim = 3200;
  const maxScale = Math.min(
    scale,
    maxDim / Math.max(1, baseViewport.width),
    maxDim / Math.max(1, baseViewport.height)
  );
  const safeScale = Math.max(1, maxScale);
  const viewport = page.getViewport({ scale: safeScale });

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.floor(viewport.width));
  canvas.height = Math.max(1, Math.floor(viewport.height));

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Could not initialize image export canvas.');
  }

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  await page.render({
    canvas,
    canvasContext: ctx,
    viewport,
  }).promise;

  const mime = format === 'png' ? 'image/png' : 'image/jpeg';
  const quality = format === 'jpg' ? 0.92 : undefined;

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (out) => {
        if (out && out.size > 0) {
          resolve(out);
        } else {
          reject(new Error(`Failed to encode PDF page ${pageNumber} as ${format.toUpperCase()}.`));
        }
      },
      mime,
      quality
    );
  });

  canvas.width = 0;
  canvas.height = 0;
  return blob;
}

/**
 * Parses a human-friendly page range string (e.g., "1, 3, 5" or "2-4" or "1-2, 5")
 * into sorted, unique, valid 1-based page numbers within [1, totalPages].
 */
export function parsePageSelectionInput(rawInput: string, totalPages: number): number[] {
  const result = new Set<number>();
  const parts = rawInput
    .split(/[,;\s]+/)
    .map((p) => p.trim())
    .filter(Boolean);

  for (const part of parts) {
    const rangeMatch = /^(\d+)\s*-\s*(\d+)$/.exec(part);
    if (rangeMatch) {
      const a = Number.parseInt(rangeMatch[1], 10);
      const b = Number.parseInt(rangeMatch[2], 10);
      if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
      const start = Math.max(1, Math.min(a, b));
      const end = Math.min(totalPages, Math.max(a, b));
      for (let p = start; p <= end; p += 1) {
        result.add(p);
      }
      continue;
    }

    const single = Number.parseInt(part, 10);
    if (Number.isFinite(single) && single >= 1 && single <= totalPages) {
      result.add(single);
    }
  }

  return Array.from(result).sort((a, b) => a - b);
}

/**
 * Formats a sorted array of page numbers into a concise label (e.g., [1,2,3,5] -> "1-3, 5").
 */
export function formatPageSelectionSummary(pages: number[]): string {
  if (pages.length === 0) return '';
  const sorted = Array.from(new Set(pages)).sort((a, b) => a - b);
  const ranges: string[] = [];
  let start = sorted[0];
  let prev = sorted[0];

  for (let i = 1; i < sorted.length; i += 1) {
    if (sorted[i] === prev + 1) {
      prev = sorted[i];
    } else {
      ranges.push(start === prev ? `${start}` : `${start}-${prev}`);
      start = sorted[i];
      prev = sorted[i];
    }
  }
  ranges.push(start === prev ? `${start}` : `${start}-${prev}`);
  return ranges.join(', ');
}

function cleanFileStem(name: string): string {
  const base = stripExtension(name || 'document')
    .replace(/[\r\n"/\\<>:*?|]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  return base || 'document';
}

/**
 * Exports selected PDF pages as crisp PNG or JPG images.
 * - Single page: downloads directly as `<name>-Page-<N>.<ext>`.
 * - Multiple pages: downloads as a single ZIP archive (default, mobile-safe) or individual image files.
 */
export async function exportPdfPagesAsImages(params: {
  pdf: PdfDocumentProxy;
  baseName: string;
  format: 'png' | 'jpg';
  pageNumbers: number[];
  scale?: number;
  delivery?: 'zip' | 'individual';
  onProgress?: (current: number, total: number, pageNumber: number) => void;
}): Promise<{ downloadedName: string; pageCount: number }> {
  const {
    pdf,
    baseName,
    format,
    pageNumbers,
    scale = 2.0,
    delivery = 'zip',
    onProgress,
  } = params;

  const sortedPages = Array.from(new Set(pageNumbers))
    .filter((p) => p >= 1 && p <= pdf.numPages)
    .sort((a, b) => a - b);

  if (sortedPages.length === 0) {
    throw new Error('Select at least one PDF page to download.');
  }

  const stem = cleanFileStem(baseName);

  // Single selected page -> direct PNG / JPG download
  if (sortedPages.length === 1) {
    const pageNum = sortedPages[0];
    onProgress?.(1, 1, pageNum);
    const imgBlob = await renderPdfPageToImageBlob(pdf, pageNum, format, scale);
    const outName = `${stem}-Page-${pageNum}.${format}`;
    triggerBlobDownload(imgBlob, outName);
    return { downloadedName: outName, pageCount: 1 };
  }

  // Multiple selected pages -> individual downloads if requested
  if (delivery === 'individual') {
    for (let i = 0; i < sortedPages.length; i += 1) {
      const pageNum = sortedPages[i];
      onProgress?.(i + 1, sortedPages.length, pageNum);
      const imgBlob = await renderPdfPageToImageBlob(pdf, pageNum, format, scale);
      const outName = `${stem}-Page-${pageNum}.${format}`;
      triggerBlobDownload(imgBlob, outName);
      if (i < sortedPages.length - 1) {
        await new Promise((r) => window.setTimeout(r, 260));
      }
    }
    return {
      downloadedName: `${sortedPages.length} ${format.toUpperCase()} files`,
      pageCount: sortedPages.length,
    };
  }

  // Multiple selected pages -> single clean ZIP archive (fast, level 0 store, 100% mobile-friendly)
  const zipEntries: Record<string, Uint8Array> = {};
  for (let i = 0; i < sortedPages.length; i += 1) {
    const pageNum = sortedPages[i];
    onProgress?.(i + 1, sortedPages.length, pageNum);
    const imgBlob = await renderPdfPageToImageBlob(pdf, pageNum, format, scale);
    const bytes = new Uint8Array(await imgBlob.arrayBuffer());
    const padded = String(pageNum).padStart(String(pdf.numPages).length, '0');
    zipEntries[`${stem}-Page-${padded}.${format}`] = bytes;
  }

  const zipped = zipSync(zipEntries, { level: 0 });
  const zipCopy = new Uint8Array(zipped.byteLength);
  zipCopy.set(zipped);
  const zipBlob = new Blob([zipCopy.buffer], { type: 'application/zip' });
  const rangeTag =
    sortedPages.length === pdf.numPages
      ? `All-${pdf.numPages}-Pages`
      : `Pages-${formatPageSelectionSummary(sortedPages).replace(/\s+/g, '')}`;
  const zipName = `${stem}-${rangeTag}-${format.toUpperCase()}.zip`;
  triggerBlobDownload(zipBlob, zipName);
  return { downloadedName: zipName, pageCount: sortedPages.length };
}

/**
 * Converts an image Blob (PNG, JPG, JPEG, WEBP) to PNG, JPG, or PDF on explicit user request
 * without ever modifying the original stored file in the vault.
 */
export async function convertImageBlobAndDownload(params: {
  sourceBlob: Blob;
  baseName: string;
  targetFormat: 'png' | 'jpg' | 'pdf';
}): Promise<{ downloadedName: string }> {
  const { sourceBlob, baseName, targetFormat } = params;
  const stem = cleanFileStem(baseName);

  if (targetFormat === 'pdf') {
    const pdfBlob = await buildPdfFromImageBlob(sourceBlob);
    const outName = `${stem}.pdf`;
    triggerBlobDownload(pdfBlob, outName);
    return { downloadedName: outName };
  }

  const objectUrl = URL.createObjectURL(sourceBlob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not decode image for format conversion.'));
      el.src = objectUrl;
    });

    const width = img.naturalWidth || img.width;
    const height = img.naturalHeight || img.height;
    if (!width || !height) {
      throw new Error('Image dimensions could not be read.');
    }

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Browser canvas is unavailable.');
    }

    if (targetFormat === 'jpg') {
      // Fill solid white so transparent PNGs convert cleanly to JPG without black boxes
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, width, height);
    }
    ctx.drawImage(img, 0, 0, width, height);

    const mime = targetFormat === 'png' ? 'image/png' : 'image/jpeg';
    const outBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (b) => {
          if (b && b.size > 0) resolve(b);
          else reject(new Error(`Failed to convert image to ${targetFormat.toUpperCase()}.`));
        },
        mime,
        targetFormat === 'jpg' ? 0.92 : undefined
      );
    });

    canvas.width = 0;
    canvas.height = 0;
    const outName = `${stem}.${targetFormat}`;
    triggerBlobDownload(outBlob, outName);
    return { downloadedName: outName };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
