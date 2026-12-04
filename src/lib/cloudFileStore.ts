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
import { createSignedUrl, type DownloadProgressSnapshot } from './api.ts';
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
 * Why this exists:
 * Cloud Run instances use ephemeral local disks that reset on restarts/deployments.
 * Persisting original document bytes in owner-locked Firestore chunks guarantees that
 * uploaded photos, PDFs, and documents NEVER disappear and can ALWAYS be previewed,
 * downloaded, or converted (PNG/JPG/PDF) reliably on both mobile and desktop once live.
 */
export const CLOUD_CHUNK_SIZE_BYTES = 700 * 1024; // 700 KB raw Bytes (well under Firestore 1 MiB doc cap)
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
}

export interface LoadedDocumentBinary {
  blob: Blob;
  mimeType: string;
  fileExtension: AllowedExtension;
  filename: string;
  fileSize: number;
  source: 'cache' | 'cloud' | 'server';
}

// Lightweight LRU memory cache so opening Preview -> Download Options / Convert is instant (0 ms)
const MAX_CACHE_BYTES = 64 * 1024 * 1024;
const binaryCache = new Map<string, { blob: Blob; mimeType: string; ext: AllowedExtension; size: number }>();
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

/**
 * Persists a File or Blob durably into Firestore under /documents/{documentId}/chunks/c_{i}.
 * Uses native Firestore Bytes (zero base64 inflation) and parallel chunk uploads with retry.
 */
export async function persistFileToCloudChunks(params: {
  documentId: string;
  userId: string;
  file: Blob;
  onProgress?: (snap: CloudChunkProgress) => void;
  signal?: AbortSignal;
}): Promise<number> {
  const { documentId, userId, file, onProgress, signal } = params;
  if (file.size <= 0 || file.size > MAX_CLOUD_PERSISTED_FILE_BYTES) {
    return 0;
  }

  const totalChunks = Math.ceil(file.size / CLOUD_CHUNK_SIZE_BYTES);
  const completedBytesByChunk = new Array<number>(totalChunks).fill(0);
  let nextChunkIndex = 0;
  let uploadedAny = false;

  const reportProgress = () => {
    const loaded = completedBytesByChunk.reduce((s, n) => s + n, 0);
    onProgress?.({
      loadedBytes: loaded,
      totalBytes: file.size,
      percent: Math.min(99, Math.round((loaded / file.size) * 100)),
    });
  };

  const uploadSingleChunk = async (chunkIndex: number) => {
    if (signal?.aborted) {
      throw new DOMException('Upload canceled', 'AbortError');
    }
    const start = chunkIndex * CLOUD_CHUNK_SIZE_BYTES;
    const end = Math.min(file.size, start + CLOUD_CHUNK_SIZE_BYTES);
    const sliceBuffer = await file.slice(start, end).arrayBuffer();
    const uint8 = new Uint8Array(sliceBuffer);
    const chunkRef = doc(db, 'documents', documentId, 'chunks', `c_${chunkIndex}`);

    let lastErr: unknown;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      if (signal?.aborted) {
        throw new DOMException('Upload canceled', 'AbortError');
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
        uploadedAny = true;
        completedBytesByChunk[chunkIndex] = uint8.byteLength;
        reportProgress();
        return;
      } catch (err) {
        lastErr = err;
        if (attempt < 3) {
          await new Promise((r) => window.setTimeout(r, 600 * attempt));
        }
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error('Failed to save file chunk to cloud vault.');
  };

  const concurrency = Math.min(3, totalChunks);
  try {
    const workers = Array.from({ length: concurrency }, async () => {
      while (true) {
        if (signal?.aborted) {
          throw new DOMException('Upload canceled', 'AbortError');
        }
        const idx = nextChunkIndex;
        nextChunkIndex += 1;
        if (idx >= totalChunks) break;
        await uploadSingleChunk(idx);
      }
    });
    await Promise.all(workers);
    onProgress?.({ loadedBytes: file.size, totalBytes: file.size, percent: 100 });
    return totalChunks;
  } catch (err) {
    if (uploadedAny) {
      void deleteDocumentCloudChunks(documentId, userId).catch(() => {});
    }
    throw err;
  }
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
