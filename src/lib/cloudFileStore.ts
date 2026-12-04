import {
  Bytes,
  collection,
  doc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  createSignedUrl,
  getAdaptiveTransferSettings,
  type DownloadProgressSnapshot,
} from './api.ts';
import { db } from './firebase.ts';
import {
  buildPreservedDownloadFilename,
  EXTENSION_TO_MIME,
  resolveDocumentExtension,
  type AllowedExtension,
  type VaultDocument,
} from '../types/vault.ts';

/**
 * Durable Cloud Firestore binary chunk storage for RIKZEN DOCUMENT.
 *
 * Files up to 50 MB (photos, scans, PDFs, Word docs) upload directly from the browser
 * to Google Cloud Firestore in mobile-safe adaptive chunks (256 KB on 2G, 512 KB on 3G,
 * 700 KB on 4G/Wi-Fi) with chunk-level resume, offline wait, and automatic retries.
 * Files never vanish across Cloud Run restarts or live deployments.
 */
export const CLOUD_CHUNK_SIZE_BYTES = 700 * 1024; // 700 KB max raw Bytes (well under Firestore 1 MiB doc cap)
export const MAX_CLOUD_PERSISTED_FILE_BYTES = 50 * 1024 * 1024; // 50 MB durable cloud storage per file

export class MissingVaultFileError extends Error {
  readonly code = 'MISSING_VAULT_FILE';
  constructor(message?: string) {
    super(
      message ||
        'This older document file is no longer in temporary storage. Please re-upload it once to save it permanently in your cloud vault.'
    );
    this.name = 'MissingVaultFileError';
  }
}

export interface CloudChunkProgress {
  loadedBytes: number;
  totalBytes: number;
  percent: number;
  speedBytesPerSec: number;
  phase: 'uploading' | 'retrying' | 'finalizing';
  attempt: number;
}

export interface CloudUploadResumeState {
  chunkSizeBytes: number;
  completedIndices: Set<number>;
}

export interface LoadedDocumentBinary {
  blob: Blob;
  mimeType: string;
  fileExtension: AllowedExtension;
  filename: string;
  fileSize: number;
  source: 'cache' | 'cloud' | 'server';
}

/**
 * Verifies the actual binary magic header of a File/Blob in the browser before uploading
 * so corrupted or spoofed files are caught immediately without wasting mobile data.
 */
export async function validateClientFileMagicBytes(
  file: Blob,
  expectedExt: AllowedExtension
): Promise<boolean> {
  if (file.size < 4) return false;
  const headerBuf = await file.slice(0, 32).arrayBuffer();
  const b = new Uint8Array(headerBuf);
  if (b.length < 4) return false;

  let detected: AllowedExtension | null = null;

  // PDF: %PDF
  if (b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46) {
    detected = 'pdf';
  }
  // JPEG: FF D8 FF
  else if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
    detected = 'jpg';
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  else if (
    b.length >= 8 &&
    b[0] === 0x89 &&
    b[1] === 0x50 &&
    b[2] === 0x4e &&
    b[3] === 0x47 &&
    b[4] === 0x0d &&
    b[5] === 0x0a &&
    b[6] === 0x1a &&
    b[7] === 0x0a
  ) {
    detected = 'png';
  }
  // WEBP: RIFF....WEBP
  else if (
    b.length >= 12 &&
    b[0] === 0x52 &&
    b[1] === 0x49 &&
    b[2] === 0x46 &&
    b[3] === 0x46 &&
    b[8] === 0x57 &&
    b[9] === 0x45 &&
    b[10] === 0x42 &&
    b[11] === 0x50
  ) {
    detected = 'webp';
  }
  // DOC (OLE2)
  else if (b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0) {
    detected = 'doc';
  }
  // DOCX (ZIP PK)
  else if (
    b[0] === 0x50 &&
    b[1] === 0x4b &&
    (b[2] === 0x03 || b[2] === 0x05) &&
    (b[3] === 0x04 || b[3] === 0x06)
  ) {
    detected = 'docx';
  }
  // WEBM (EBML)
  else if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) {
    detected = 'webm';
  }
  // MP4 / MOV (ISO BMFF ftyp)
  else if (
    b.length >= 12 &&
    b[4] === 0x66 &&
    b[5] === 0x74 &&
    b[6] === 0x79 &&
    b[7] === 0x70
  ) {
    const isQt = b[8] === 0x71 && b[9] === 0x74 && b[10] === 0x20 && b[11] === 0x20;
    detected = isQt ? 'mov' : 'mp4';
  }

  if (!detected) return false;
  if (expectedExt === 'jpg' || expectedExt === 'jpeg') return detected === 'jpg';
  if (expectedExt === 'mp4' || expectedExt === 'mov') {
    return detected === 'mp4' || detected === 'mov';
  }
  return detected === expectedExt;
}

// Lightweight LRU memory cache so opening Preview -> Download Options / Convert is instant (0 ms)
const MAX_CACHE_BYTES = 64 * 1024 * 1024;
const binaryCache = new Map<
  string,
  { blob: Blob; mimeType: string; ext: AllowedExtension; size: number }
>();
let cachedTotalBytes = 0;

function getCacheKey(docId: string, storagePath: string): string {
  return `${docId}::${storagePath}`;
}

export function putBinaryInCache(
  docId: string,
  storagePath: string,
  blob: Blob,
  mimeType: string,
  ext: AllowedExtension
): void {
  if (blob.size <= 0 || blob.size > 35 * 1024 * 1024) return;
  const key = getCacheKey(docId, storagePath);
  const existing = binaryCache.get(key);
  if (existing) {
    cachedTotalBytes -= existing.size;
    binaryCache.delete(key);
  }
  while (cachedTotalBytes + blob.size > MAX_CACHE_BYTES && binaryCache.size > 0) {
    const oldestKey = binaryCache.keys().next().value;
    if (!oldestKey) break;
    const oldest = binaryCache.get(oldestKey);
    binaryCache.delete(oldestKey);
    if (oldest) cachedTotalBytes -= oldest.size;
  }
  binaryCache.set(key, { blob, mimeType, ext, size: blob.size });
  cachedTotalBytes += blob.size;
}

export function evictBinaryFromCache(docId: string): void {
  for (const [key, entry] of binaryCache.entries()) {
    if (key.startsWith(`${docId}::`)) {
      cachedTotalBytes -= entry.size;
      binaryCache.delete(key);
    }
  }
}

export function clearBinaryCache(): void {
  binaryCache.clear();
  cachedTotalBytes = 0;
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Upload canceled', 'AbortError'));
      return;
    }
    const timer = window.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      window.clearTimeout(timer);
      reject(new DOMException('Upload canceled', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function waitForOnlineIfOffline(signal?: AbortSignal): Promise<void> {
  if (typeof navigator === 'undefined' || navigator.onLine !== false) return;
  await new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Upload canceled', 'AbortError'));
      return;
    }
    const onOnline = () => {
      cleanup();
      resolve();
    };
    const onAbort = () => {
      cleanup();
      reject(new DOMException('Upload canceled', 'AbortError'));
    };
    const timeout = window.setTimeout(() => {
      cleanup();
      reject(new Error('No internet connection. Reconnect and tap Retry to resume.'));
    }, 20_000);
    const cleanup = () => {
      window.clearTimeout(timeout);
      window.removeEventListener('online', onOnline);
      signal?.removeEventListener('abort', onAbort);
    };
    window.addEventListener('online', onOnline, { once: true });
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Persists a File or Blob durably into Firestore under /documents/{documentId}/chunks/c_{i}.
 * - Adaptive chunk sizes (256 KB on 2G, 512 KB on 3G, 700 KB on 4G/Wi-Fi) for Android & mobile reliability.
 * - Supports true chunk-level resume: pass `resumeState` to skip chunks already saved before a drop.
 * - Uses native Firestore Bytes (zero base64 inflation) with exponential backoff retries & offline wait.
 */
export async function persistFileToCloudChunks(params: {
  documentId: string;
  userId: string;
  file: Blob;
  resumeState?: CloudUploadResumeState;
  onResumeStateReady?: (state: CloudUploadResumeState) => void;
  onProgress?: (snap: CloudChunkProgress) => void;
  signal?: AbortSignal;
}): Promise<number> {
  const { documentId, userId, file, onProgress, signal } = params;
  if (file.size <= 0 || file.size > MAX_CLOUD_PERSISTED_FILE_BYTES) {
    return 0;
  }

  const settings = getAdaptiveTransferSettings();
  // Keep chunkSize consistent across retries/resumes for the same file
  const chunkSizeBytes = Math.min(
    CLOUD_CHUNK_SIZE_BYTES,
    Math.max(256 * 1024, params.resumeState?.chunkSizeBytes || settings.cloudChunkSizeBytes)
  );
  // Ensure total chunk count never exceeds Firestore security rule cap (256)
  const effectiveChunkSize =
    Math.ceil(file.size / chunkSizeBytes) > 256
      ? Math.min(CLOUD_CHUNK_SIZE_BYTES, Math.ceil(file.size / 250))
      : chunkSizeBytes;

  const totalChunks = Math.ceil(file.size / effectiveChunkSize);
  const completedSet = params.resumeState?.completedIndices
    ? new Set<number>(params.resumeState.completedIndices)
    : new Set<number>();

  const activeResumeState: CloudUploadResumeState = {
    chunkSizeBytes: effectiveChunkSize,
    completedIndices: completedSet,
  };
  params.onResumeStateReady?.(activeResumeState);

  const completedBytesByChunk = new Array<number>(totalChunks).fill(0);
  const pendingIndices: number[] = [];

  for (let i = 0; i < totalChunks; i += 1) {
    const start = i * effectiveChunkSize;
    const end = Math.min(file.size, start + effectiveChunkSize);
    const len = end - start;
    if (completedSet.has(i)) {
      completedBytesByChunk[i] = len;
    } else {
      pendingIndices.push(i);
    }
  }

  let speedStartTime = performance.now();
  let speedStartBytes = completedBytesByChunk.reduce((s, n) => s + n, 0);
  let smoothedBps = 0;

  const reportProgress = (phase: 'uploading' | 'retrying' | 'finalizing', attempt = 1) => {
    const loaded = completedBytesByChunk.reduce((s, n) => s + n, 0);
    const now = performance.now();
    const dt = (now - speedStartTime) / 1000;
    const dbBytes = loaded - speedStartBytes;
    if (dt >= 0.3 && dbBytes >= 0) {
      const instant = dbBytes / dt;
      smoothedBps = smoothedBps === 0 ? instant : smoothedBps * 0.6 + instant * 0.4;
      speedStartTime = now;
      speedStartBytes = loaded;
    }
    onProgress?.({
      loadedBytes: loaded,
      totalBytes: file.size,
      percent: Math.min(99, Math.round((loaded / file.size) * 100)),
      speedBytesPerSec: Math.round(smoothedBps),
      phase,
      attempt,
    });
  };

  reportProgress('uploading', 1);

  if (pendingIndices.length === 0) {
    onProgress?.({
      loadedBytes: file.size,
      totalBytes: file.size,
      percent: 100,
      speedBytesPerSec: 0,
      phase: 'finalizing',
      attempt: 1,
    });
    return totalChunks;
  }

  let cursor = 0;
  const maxAttempts = 4;

  const uploadSingleChunk = async (chunkIndex: number) => {
    if (signal?.aborted) {
      throw new DOMException('Upload canceled', 'AbortError');
    }
    const start = chunkIndex * effectiveChunkSize;
    const end = Math.min(file.size, start + effectiveChunkSize);
    const sliceBuffer = await file.slice(start, end).arrayBuffer();
    const uint8 = new Uint8Array(sliceBuffer);
    const chunkRef = doc(db, 'documents', documentId, 'chunks', `c_${chunkIndex}`);

    let lastErr: unknown;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      if (signal?.aborted) {
        throw new DOMException('Upload canceled', 'AbortError');
      }
      if (attempt > 1) {
        reportProgress('retrying', attempt);
        await waitForOnlineIfOffline(signal);
        await sleepWithAbort(Math.min(8000, 900 * Math.pow(2, attempt - 2)), signal);
      }

      try {
        await setDoc(chunkRef, {
          userId,
          documentId,
          chunkIndex,
          totalChunks,
          byteLength: uint8.byteLength,
          data: Bytes.fromUint8Array(uint8),
          createdAt: serverTimestamp(),
        });
        completedSet.add(chunkIndex);
        completedBytesByChunk[chunkIndex] = uint8.byteLength;
        reportProgress('uploading', 1);
        return;
      } catch (err) {
        lastErr = err;
        const msg = err instanceof Error ? err.message.toLowerCase() : '';
        // Do not retry non-transient permission/validation errors
        if (msg.includes('permission-denied') || msg.includes('missing or insufficient permissions')) {
          throw new Error(
            'Permission denied while saving document. Please sign out and sign back in with your verified Google account.'
          );
        }
      }
    }

    const detail = lastErr instanceof Error ? lastErr.message : 'Network connection interrupted.';
    throw new Error(
      `Upload paused at chunk ${chunkIndex + 1}/${totalChunks} (${detail}). Tap Retry to resume.`
    );
  };

  const concurrency = Math.min(settings.maxParallelChunks, pendingIndices.length);
  const workers = Array.from({ length: concurrency }, async () => {
    while (true) {
      if (signal?.aborted) {
        throw new DOMException('Upload canceled', 'AbortError');
      }
      const nextPos = cursor;
      cursor += 1;
      if (nextPos >= pendingIndices.length) break;
      await uploadSingleChunk(pendingIndices[nextPos]);
    }
  });

  await Promise.all(workers);

  onProgress?.({
    loadedBytes: file.size,
    totalBytes: file.size,
    percent: 99,
    speedBytesPerSec: Math.round(smoothedBps),
    phase: 'finalizing',
    attempt: 1,
  });

  return totalChunks;
}

/**
 * Deletes all durable Firestore binary chunks belonging to a document.
 */
export async function deleteDocumentCloudChunks(documentId: string, userId: string): Promise<void> {
  evictBinaryFromCache(documentId);
  try {
    const chunksQuery = query(
      collection(db, 'documents', documentId, 'chunks'),
      where('userId', '==', userId)
    );
    const snap = await getDocs(chunksQuery);
    if (snap.empty) return;

    const docs = snap.docs;
    for (let i = 0; i < docs.length; i += 350) {
      const batch = writeBatch(db);
      for (const d of docs.slice(i, i + 350)) {
        batch.delete(d.ref);
      }
      await batch.commit();
    }
  } catch {
    // Non-fatal if document had no cloud chunks
  }
}

/**
 * Reads a document's original binary bytes cleanly:
 * 1. Instant LRU memory cache
 * 2. Permanent Cloud Firestore chunks (survives every restart & live deployment)
 * 3. Express server signed URL fallback (with automatic background backfill to Cloud Firestore)
 * Throws MissingVaultFileError if the file is absent from both cloud and server storage.
 */
export async function loadDocumentBinary(params: {
  docItem: VaultDocument;
  userId: string;
  onProgress?: (snap: DownloadProgressSnapshot) => void;
  signal?: AbortSignal;
}): Promise<LoadedDocumentBinary> {
  const { docItem, userId, onProgress, signal } = params;
  const trueExt = resolveDocumentExtension(docItem);
  const canonicalMime = EXTENSION_TO_MIME[trueExt] || docItem.fileType || 'application/octet-stream';
  const preservedFilename = buildPreservedDownloadFilename(
    docItem.name,
    docItem.originalFilename,
    trueExt
  );

  // 1. Check in-memory LRU cache first
  const cacheKey = getCacheKey(docItem.id, docItem.storagePath);
  const cached = binaryCache.get(cacheKey);
  if (cached) {
    onProgress?.({
      loadedBytes: cached.size,
      totalBytes: cached.size,
      percent: 100,
    });
    return {
      blob: cached.blob,
      mimeType: cached.mimeType,
      fileExtension: cached.ext,
      filename: buildPreservedDownloadFilename(docItem.name, docItem.originalFilename, cached.ext),
      fileSize: cached.size,
      source: 'cache',
    };
  }

  if (signal?.aborted) {
    throw new DOMException('Operation canceled', 'AbortError');
  }

  // 2. Try permanent Cloud Firestore chunks
  try {
    onProgress?.({
      loadedBytes: 0,
      totalBytes: docItem.fileSize || 0,
      percent: 15,
    });

    const chunksQuery = query(
      collection(db, 'documents', docItem.id, 'chunks'),
      where('userId', '==', userId)
    );
    const snap = await getDocs(chunksQuery);

    if (signal?.aborted) {
      throw new DOMException('Operation canceled', 'AbortError');
    }

    if (!snap.empty) {
      const entries = snap.docs
        .map((d) => {
          const data = d.data();
          const rawBytes = data.data instanceof Bytes ? data.data.toUint8Array() : null;
          return {
            chunkIndex: Number(data.chunkIndex ?? 0),
            totalChunks: Number(data.totalChunks ?? 1),
            bytes: rawBytes,
          };
        })
        .filter((e): e is { chunkIndex: number; totalChunks: number; bytes: Uint8Array } =>
          Boolean(e.bytes && e.bytes.byteLength > 0)
        )
        .sort((a, b) => a.chunkIndex - b.chunkIndex);

      if (entries.length > 0 && entries.length === entries[0].totalChunks) {
        const totalSize = entries.reduce((sum, e) => sum + e.bytes.byteLength, 0);
        const merged = new Uint8Array(totalSize);
        let offset = 0;
        for (const entry of entries) {
          merged.set(entry.bytes, offset);
          offset += entry.bytes.byteLength;
        }

        const blob = new Blob([merged.buffer], { type: canonicalMime });
        putBinaryInCache(docItem.id, docItem.storagePath, blob, canonicalMime, trueExt);

        onProgress?.({
          loadedBytes: totalSize,
          totalBytes: totalSize,
          percent: 100,
        });

        return {
          blob,
          mimeType: canonicalMime,
          fileExtension: trueExt,
          filename: preservedFilename,
          fileSize: totalSize,
          source: 'cloud',
        };
      }
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    // Continue to Express server fallback
  }

  // 3. Fallback to Express server signed URL
  let signed;
  try {
    signed = await createSignedUrl({
      storagePath: docItem.storagePath,
      filename: preservedFilename,
      disposition: 'inline',
      expiresInSeconds: 600,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (
      msg.toLowerCase().includes('not found') ||
      msg.toLowerCase().includes('no longer exists') ||
      msg.toLowerCase().includes('empty')
    ) {
      throw new MissingVaultFileError();
    }
    throw err;
  }

  const res = await fetch(signed.url, {
    method: 'GET',
    cache: 'no-store',
    signal,
  });

  if (res.status === 404 || res.status === 422) {
    throw new MissingVaultFileError();
  }
  if (!res.ok) {
    let errMsg = 'Could not load document file. Please retry.';
    try {
      const j = (await res.json()) as { error?: string };
      if (j.error) errMsg = j.error;
    } catch {
      // ignore
    }
    throw new Error(errMsg);
  }

  const responseMime = (res.headers.get('content-type') || signed.mimeType || canonicalMime)
    .split(';')[0]
    .trim()
    .toLowerCase();
  if (responseMime === 'application/json' || responseMime === 'text/html') {
    throw new Error('Unexpected response received instead of the document file.');
  }

  const contentLength = Number(res.headers.get('content-length') || signed.fileSize || 0);
  const chunks: Uint8Array[] = [];
  let loadedBytes = 0;

  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        chunks.push(value);
        loadedBytes += value.byteLength;
        const denom = contentLength > 0 ? contentLength : loadedBytes;
        onProgress?.({
          loadedBytes,
          totalBytes: denom,
          percent: Math.min(99, Math.round((loadedBytes / denom) * 100)),
        });
      }
    }
  } else {
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.byteLength > 0) {
      chunks.push(buf);
      loadedBytes = buf.byteLength;
    }
  }

  if (loadedBytes === 0) {
    throw new MissingVaultFileError('Document file was empty. Please re-upload it.');
  }

  const blobParts: BlobPart[] = chunks.map((c) => {
    const copy = new Uint8Array(c.byteLength);
    copy.set(c);
    return copy.buffer;
  });
  const blob = new Blob(blobParts, { type: responseMime });
  const finalExt = signed.fileExtension || trueExt;
  const finalFilename = buildPreservedDownloadFilename(
    signed.filename || docItem.name,
    docItem.originalFilename,
    finalExt
  );

  putBinaryInCache(docItem.id, docItem.storagePath, blob, responseMime, finalExt);

  // Silent best-effort backfill into permanent Cloud Firestore so future restarts never lose this file
  if (blob.size <= MAX_CLOUD_PERSISTED_FILE_BYTES) {
    void persistFileToCloudChunks({
      documentId: docItem.id,
      userId,
      file: blob,
    }).catch(() => {});
  }

  onProgress?.({
    loadedBytes,
    totalBytes: loadedBytes,
    percent: 100,
  });

  return {
    blob,
    mimeType: responseMime,
    fileExtension: finalExt,
    filename: finalFilename,
    fileSize: loadedBytes,
    source: 'server',
  };
}

/**
 * Triggers a reliable browser file save with the exact desired filename and extension.
 */
export function triggerBlobDownload(blob: Blob, filename: string): void {
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = filename;
  link.rel = 'noopener';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Generous 60s delay so mobile Safari/Chrome finish reading the object URL before revocation
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
}
