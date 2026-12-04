import { auth } from './firebase.ts';
import {
  buildPreservedDownloadFilename,
  EXTENSION_TO_MIME,
  type AllowedExtension,
  type StorageSummary,
} from '../types/vault.ts';

async function getBearerToken(forceRefresh = false): Promise<string> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Please sign in again to access your private vault.');
  }
  return user.getIdToken(forceRefresh);
}

export interface UploadedFileResponse {
  storagePath: string;
  fileSize: number;
  fileType: string;
  fileExtension: AllowedExtension;
  originalFilename: string;
  storageSummary?: StorageSummary;
}

export interface UploadProgressSnapshot {
  loadedBytes: number;
  totalBytes: number;
  percent: number;
  speedBytesPerSec: number;
  phase: 'uploading' | 'retrying' | 'finalizing';
  attempt: number;
  uploadId?: string;
}

export interface DownloadProgressSnapshot {
  loadedBytes: number;
  totalBytes: number;
  percent: number;
  indeterminate?: boolean;
}

export interface SignedUrlResponse {
  url: string;
  expiresAt: string;
  ttlSeconds: number;
  filename: string;
  mimeType: string;
  fileSize: number;
  fileExtension: AllowedExtension;
}

export interface AdaptiveTransferSettings {
  chunkSizeBytes: number;
  cloudChunkSizeBytes: number;
  maxParallelUploads: number;
  maxParallelChunks: number;
  directThresholdBytes: number;
  networkLabel: string;
}

interface NetworkInformationLike {
  effectiveType?: string;
  saveData?: boolean;
}

/**
 * Chooses conservative mobile-safe chunk sizes & concurrency based on browser network hints
 * without over-relying on imprecise mobile speed estimates.
 */
export function getAdaptiveTransferSettings(): AdaptiveTransferSettings {
  const nav =
    typeof navigator !== 'undefined'
      ? (navigator as Navigator & { connection?: NetworkInformationLike })
      : null;
  const conn = nav?.connection;
  const effectiveType = conn?.effectiveType || '';
  const saveData = Boolean(conn?.saveData);

  if (saveData || effectiveType === 'slow-2g' || effectiveType === '2g') {
    return {
      chunkSizeBytes: 1 * 1024 * 1024, // 1 MB server chunks
      cloudChunkSizeBytes: 256 * 1024, // 256 KB cloud chunks for flaky 2G
      maxParallelUploads: 1,
      maxParallelChunks: 1,
      directThresholdBytes: 4 * 1024 * 1024, // <= 4 MB direct
      networkLabel: 'Mobile 2G · 256 KB chunks',
    };
  }
  if (effectiveType === '3g') {
    return {
      chunkSizeBytes: 2 * 1024 * 1024, // 2 MB server chunks
      cloudChunkSizeBytes: 512 * 1024, // 512 KB cloud chunks for stable 3G
      maxParallelUploads: 1,
      maxParallelChunks: 2,
      directThresholdBytes: 8 * 1024 * 1024, // <= 8 MB direct (5 MB JPG uses direct fast upload)
      networkLabel: 'Mobile 3G · 512 KB chunks',
    };
  }
  return {
    chunkSizeBytes: 4 * 1024 * 1024, // 4 MB server chunks
    cloudChunkSizeBytes: 700 * 1024, // 700 KB cloud chunks for 4G/5G/Wi-Fi
    maxParallelUploads: 2,
    maxParallelChunks: 3,
    directThresholdBytes: 10 * 1024 * 1024, // <= 10 MB direct
    networkLabel: 'Auto · 700 KB chunks',
  };
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Operation canceled', 'AbortError'));
      return;
    }
    const timer = window.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      window.clearTimeout(timer);
      reject(new DOMException('Operation canceled', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function waitForOnlineIfOffline(signal?: AbortSignal): Promise<void> {
  if (typeof navigator === 'undefined' || navigator.onLine !== false) return;
  await new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Operation canceled', 'AbortError'));
      return;
    }
    const onOnline = () => {
      cleanup();
      resolve();
    };
    const onAbort = () => {
      cleanup();
      reject(new DOMException('Operation canceled', 'AbortError'));
    };
    const timeout = window.setTimeout(() => {
      cleanup();
      reject(new Error('Network offline. Reconnect and click Retry to resume.'));
    }, 15_000);
    const cleanup = () => {
      window.clearTimeout(timeout);
      window.removeEventListener('online', onOnline);
      signal?.removeEventListener('abort', onAbort);
    };
    window.addEventListener('online', onOnline, { once: true });
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

class SpeedTracker {
  private lastTime = performance.now();
  private lastBytes = 0;
  private smoothedBps = 0;

  reset(initialBytes = 0) {
    this.lastTime = performance.now();
    this.lastBytes = initialBytes;
    this.smoothedBps = 0;
  }

  sample(currentBytes: number): number {
    const now = performance.now();
    const dt = (now - this.lastTime) / 1000;
    const db = currentBytes - this.lastBytes;
    if (dt >= 0.25 && db >= 0) {
      const instant = db / dt;
      this.smoothedBps = this.smoothedBps === 0 ? instant : this.smoothedBps * 0.65 + instant * 0.35;
      this.lastTime = now;
      this.lastBytes = currentBytes;
    }
    return Math.round(this.smoothedBps);
  }
}

function isRetryableStatus(status: number): boolean {
  return status === 0 || status === 408 || status === 429 || (status >= 500 && status < 600);
}

class HttpStatusError extends Error {
  status: number;
  body?: Record<string, unknown>;
  constructor(message: string, status: number, body?: Record<string, unknown>) {
    super(message);
    this.name = 'HttpStatusError';
    this.status = status;
    this.body = body;
  }
}

export async function fetchStorageSummary(): Promise<StorageSummary> {
  const token = await getBearerToken();
  const res = await fetch('/api/storage/summary', {
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });
  const data = (await res.json()) as Partial<StorageSummary> & { error?: string };
  if (!res.ok || typeof data.effectiveQuotaBytes !== 'number') {
    throw new Error(data.error || 'Could not load storage summary.');
  }
  return data as StorageSummary;
}

/**
 * Fast single-request direct upload via XHR (for files <= adaptive threshold).
 */
function uploadDirectAttempt(params: {
  file: File;
  folderId: string;
  documentId: string;
  attempt: number;
  speedTracker: SpeedTracker;
  onProgress: (snap: UploadProgressSnapshot) => void;
  signal?: AbortSignal;
}): Promise<UploadedFileResponse> {
  return new Promise((resolve, reject) => {
    getBearerToken()
      .then((token) => {
        if (params.signal?.aborted) {
          reject(new DOMException('Upload canceled', 'AbortError'));
          return;
        }
        const xhr = new XMLHttpRequest();
        const formData = new FormData();
        formData.append('folderId', params.folderId);
        formData.append('documentId', params.documentId);
        formData.append('file', params.file, params.file.name);

        const onAbort = () => xhr.abort();
        params.signal?.addEventListener('abort', onAbort, { once: true });

        xhr.upload.addEventListener('progress', (event) => {
          if (event.lengthComputable && event.total > 0) {
            const loaded = Math.min(params.file.size, event.loaded);
            const pct = Math.min(99, Math.round((loaded / params.file.size) * 100));
            params.onProgress({
              loadedBytes: loaded,
              totalBytes: params.file.size,
              percent: pct,
              speedBytesPerSec: params.speedTracker.sample(loaded),
              phase: 'uploading',
              attempt: params.attempt,
            });
          }
        });

        xhr.addEventListener('load', () => {
          params.signal?.removeEventListener('abort', onAbort);
          if (xhr.status >= 200 && xhr.status < 300) {
            try {
              const parsed = JSON.parse(xhr.responseText) as UploadedFileResponse;
              params.onProgress({
                loadedBytes: params.file.size,
                totalBytes: params.file.size,
                percent: 100,
                speedBytesPerSec: params.speedTracker.sample(params.file.size),
                phase: 'finalizing',
                attempt: params.attempt,
              });
              resolve(parsed);
            } catch {
              reject(new HttpStatusError('Unexpected server response during upload.', 500));
            }
          } else {
            let msg = 'Upload failed. Please retry.';
            let errBody: Record<string, unknown> | undefined;
            try {
              errBody = JSON.parse(xhr.responseText) as Record<string, unknown>;
              if (typeof errBody.error === 'string') msg = errBody.error;
            } catch {
              // ignore
            }
            reject(new HttpStatusError(msg, xhr.status, errBody));
          }
        });

        xhr.addEventListener('error', () => {
          params.signal?.removeEventListener('abort', onAbort);
          reject(new HttpStatusError('Network interruption during upload.', 0));
        });

        xhr.addEventListener('timeout', () => {
          params.signal?.removeEventListener('abort', onAbort);
          reject(new HttpStatusError('Upload timed out due to slow network.', 408));
        });

        xhr.addEventListener('abort', () => {
          params.signal?.removeEventListener('abort', onAbort);
          reject(new DOMException('Upload canceled', 'AbortError'));
        });

        xhr.open('POST', '/api/files/upload');
        xhr.timeout = 120_000;
        xhr.setRequestHeader('Authorization', `Bearer ${token}`);
        xhr.send(formData);
      })
      .catch(reject);
  });
}

function sendRawChunk(params: {
  uploadId: string;
  chunk: Blob;
  offset: number;
  totalBytes: number;
  attempt: number;
  speedTracker: SpeedTracker;
  onProgress: (snap: UploadProgressSnapshot) => void;
  signal?: AbortSignal;
}): Promise<{ receivedBytes: number }> {
  return new Promise((resolve, reject) => {
    getBearerToken()
      .then((token) => {
        if (params.signal?.aborted) {
          reject(new DOMException('Upload canceled', 'AbortError'));
          return;
        }
        const xhr = new XMLHttpRequest();
        const onAbort = () => xhr.abort();
        params.signal?.addEventListener('abort', onAbort, { once: true });

        xhr.upload.addEventListener('progress', (event) => {
          if (event.lengthComputable) {
            const loaded = Math.min(params.totalBytes, params.offset + event.loaded);
            const pct = Math.min(99, Math.round((loaded / params.totalBytes) * 100));
            params.onProgress({
              loadedBytes: loaded,
              totalBytes: params.totalBytes,
              percent: pct,
              speedBytesPerSec: params.speedTracker.sample(loaded),
              phase: 'uploading',
              attempt: params.attempt,
              uploadId: params.uploadId,
            });
          }
        });

        xhr.addEventListener('load', () => {
          params.signal?.removeEventListener('abort', onAbort);
          let body: Record<string, unknown> | undefined;
          try {
            body = JSON.parse(xhr.responseText) as Record<string, unknown>;
          } catch {
            // ignore
          }
          if (xhr.status >= 200 && xhr.status < 300 && typeof body?.receivedBytes === 'number') {
            const received = body.receivedBytes;
            params.onProgress({
              loadedBytes: received,
              totalBytes: params.totalBytes,
              percent: Math.min(99, Math.round((received / params.totalBytes) * 100)),
              speedBytesPerSec: params.speedTracker.sample(received),
              phase: 'uploading',
              attempt: params.attempt,
              uploadId: params.uploadId,
            });
            resolve({ receivedBytes: received });
          } else {
            const msg = typeof body?.error === 'string' ? body.error : 'Chunk upload failed.';
            reject(new HttpStatusError(msg, xhr.status, body));
          }
        });

        xhr.addEventListener('error', () => {
          params.signal?.removeEventListener('abort', onAbort);
          reject(new HttpStatusError('Network interruption while uploading chunk.', 0));
        });

        xhr.addEventListener('timeout', () => {
          params.signal?.removeEventListener('abort', onAbort);
          reject(new HttpStatusError('Chunk upload timed out.', 408));
        });

        xhr.addEventListener('abort', () => {
          params.signal?.removeEventListener('abort', onAbort);
          reject(new DOMException('Upload canceled', 'AbortError'));
        });

        xhr.open('PATCH', `/api/files/uploads/${encodeURIComponent(params.uploadId)}`);
        xhr.timeout = 90_000;
        xhr.setRequestHeader('Authorization', `Bearer ${token}`);
        xhr.setRequestHeader('Content-Type', 'application/octet-stream');
        xhr.setRequestHeader('X-Upload-Offset', String(params.offset));
        xhr.send(params.chunk);
      })
      .catch(reject);
  });
}

export async function cancelResumableUpload(uploadId: string): Promise<void> {
  try {
    const token = await getBearerToken();
    await fetch(`/api/files/uploads/${encodeURIComponent(uploadId)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch {
    // Best-effort cleanup
  }
}

/**
 * Smart Upload Engine:
 * - Never compresses or converts original file bytes.
 * - Uses fast direct streaming upload for small files (<= adaptive threshold).
 * - Uses resumable raw binary chunked uploads for large files (> adaptive threshold) with
 *   exact byte-offset recovery, automatic exponential backoff retries, and live speed/bytes progress.
 */
export async function uploadFileSmart(params: {
  file: File;
  folderId: string;
  documentId: string;
  resumeUploadId?: string;
  onUploadIdCreated?: (uploadId: string) => void;
  onProgress: (snap: UploadProgressSnapshot) => void;
  signal?: AbortSignal;
}): Promise<UploadedFileResponse> {
  const settings = getAdaptiveTransferSettings();
  const speedTracker = new SpeedTracker();
  const maxAttempts = 4;

  // Fast single-request path for small files without an active resumable session
  if (!params.resumeUploadId && params.file.size <= settings.directThresholdBytes) {
    let lastErr: unknown;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      if (params.signal?.aborted) {
        throw new DOMException('Upload canceled', 'AbortError');
      }
      if (attempt > 1) {
        params.onProgress({
          loadedBytes: 0,
          totalBytes: params.file.size,
          percent: 0,
          speedBytesPerSec: 0,
          phase: 'retrying',
          attempt,
        });
        await waitForOnlineIfOffline(params.signal);
        await sleepWithAbort(Math.min(8000, 1000 * Math.pow(2, attempt - 2)), params.signal);
      }
      speedTracker.reset(0);
      try {
        return await uploadDirectAttempt({
          file: params.file,
          folderId: params.folderId,
          documentId: params.documentId,
          attempt,
          speedTracker,
          onProgress: params.onProgress,
          signal: params.signal,
        });
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') throw err;
        lastErr = err;
        if (err instanceof HttpStatusError && !isRetryableStatus(err.status)) {
          throw err;
        }
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error('Upload failed after multiple retries.');
  }

  // Resumable Chunked Upload path (supports large PDFs, high-res photos, videos, & seamless resume)
  let uploadId = params.resumeUploadId || '';
  let offset = 0;

  if (uploadId) {
    // Query authoritative server offset to resume from exact received byte
    try {
      const token = await getBearerToken();
      const statusRes = await fetch(`/api/files/uploads/${encodeURIComponent(uploadId)}`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: params.signal,
      });
      if (statusRes.ok) {
        const statusData = (await statusRes.json()) as { receivedBytes?: number };
        if (typeof statusData.receivedBytes === 'number' && statusData.receivedBytes >= 0) {
          offset = Math.min(params.file.size, statusData.receivedBytes);
        }
      } else {
        uploadId = '';
        offset = 0;
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err;
      uploadId = '';
      offset = 0;
    }
  }

  if (!uploadId) {
    let initErr: unknown;
    let initSucceeded = false;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      if (params.signal?.aborted) {
        throw new DOMException('Upload canceled', 'AbortError');
      }
      if (attempt > 1) {
        params.onProgress({
          loadedBytes: 0,
          totalBytes: params.file.size,
          percent: 0,
          speedBytesPerSec: 0,
          phase: 'retrying',
          attempt,
        });
        await waitForOnlineIfOffline(params.signal);
        await sleepWithAbort(Math.min(8000, 1000 * Math.pow(2, attempt - 2)), params.signal);
      }

      try {
        const token = await getBearerToken(attempt > 1);
        const initRes = await fetch('/api/files/uploads/init', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            folderId: params.folderId,
            documentId: params.documentId,
            originalFilename: params.file.name,
            fileSize: params.file.size,
            fileType: params.file.type || '',
          }),
          signal: params.signal,
        });

        const initData = (await initRes.json().catch(() => ({}))) as {
          uploadId?: string;
          receivedBytes?: number;
          error?: string;
        };

        if (initRes.ok && initData.uploadId) {
          uploadId = initData.uploadId;
          offset = initData.receivedBytes ?? 0;
          params.onUploadIdCreated?.(uploadId);
          initSucceeded = true;
          break;
        }

        const msg =
          initData.error ||
          `Upload server returned HTTP ${initRes.status || 'network error'} while starting upload.`;
        const httpErr = new HttpStatusError(msg, initRes.status, initData as Record<string, unknown>);
        initErr = httpErr;

        // Refresh token and retry once on 401; retry on transient 5xx/408/429
        if (initRes.status === 401 && attempt === 1) {
          continue;
        }
        if (!isRetryableStatus(initRes.status)) {
          break;
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') throw err;
        initErr = err;
      }
    }

    if (!initSucceeded) {
      // Automatic direct-upload fallback for files <= 25 MB if resumable init failed
      if (params.file.size <= 25 * 1024 * 1024) {
        try {
          speedTracker.reset(0);
          return await uploadDirectAttempt({
            file: params.file,
            folderId: params.folderId,
            documentId: params.documentId,
            attempt: 1,
            speedTracker,
            onProgress: params.onProgress,
            signal: params.signal,
          });
        } catch {
          // Surface original init error if direct fallback also fails
        }
      }
      throw initErr instanceof Error
        ? initErr
        : new Error('Unable to start upload session. Check your connection and tap Retry.');
    }
  }

  speedTracker.reset(offset);
  params.onProgress({
    loadedBytes: offset,
    totalBytes: params.file.size,
    percent: Math.min(99, Math.round((offset / params.file.size) * 100)),
    speedBytesPerSec: 0,
    phase: 'uploading',
    attempt: 1,
    uploadId,
  });

  const chunkSize = settings.chunkSizeBytes;

  while (offset < params.file.size) {
    if (params.signal?.aborted) {
      throw new DOMException('Upload canceled', 'AbortError');
    }

    const end = Math.min(params.file.size, offset + chunkSize);
    const slice = params.file.slice(offset, end);
    let chunkDone = false;
    let lastChunkErr: unknown;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      if (params.signal?.aborted) {
        throw new DOMException('Upload canceled', 'AbortError');
      }
      if (attempt > 1) {
        params.onProgress({
          loadedBytes: offset,
          totalBytes: params.file.size,
          percent: Math.min(99, Math.round((offset / params.file.size) * 100)),
          speedBytesPerSec: 0,
          phase: 'retrying',
          attempt,
          uploadId,
        });
        await waitForOnlineIfOffline(params.signal);
        await sleepWithAbort(Math.min(8000, 1000 * Math.pow(2, attempt - 2)), params.signal);

        // Re-sync exact server offset before resending chunk
        try {
          const token = await getBearerToken();
          const check = await fetch(`/api/files/uploads/${encodeURIComponent(uploadId)}`, {
            headers: { Authorization: `Bearer ${token}` },
            signal: params.signal,
          });
          if (check.ok) {
            const info = (await check.json()) as { receivedBytes?: number };
            if (typeof info.receivedBytes === 'number' && info.receivedBytes !== offset) {
              offset = Math.min(params.file.size, info.receivedBytes);
              chunkDone = true;
              break;
            }
          }
        } catch (syncErr) {
          if (syncErr instanceof DOMException && syncErr.name === 'AbortError') throw syncErr;
        }
      }

      try {
        const res = await sendRawChunk({
          uploadId,
          chunk: slice,
          offset,
          totalBytes: params.file.size,
          attempt,
          speedTracker,
          onProgress: params.onProgress,
          signal: params.signal,
        });
        offset = res.receivedBytes;
        chunkDone = true;
        break;
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') throw err;
        // Handle 409 offset mismatch immediately by seeking to server's exact receivedBytes
        if (
          err instanceof HttpStatusError &&
          err.status === 409 &&
          typeof err.body?.receivedBytes === 'number'
        ) {
          offset = Math.min(params.file.size, err.body.receivedBytes);
          chunkDone = true;
          break;
        }
        lastChunkErr = err;
        if (err instanceof HttpStatusError && !isRetryableStatus(err.status)) {
          throw err;
        }
      }
    }

    if (!chunkDone) {
      throw lastChunkErr instanceof Error
        ? lastChunkErr
        : new Error('Upload interrupted. Click Retry to resume from where it stopped.');
    }
  }

  // Finalize & commit uploaded file atomically
  params.onProgress({
    loadedBytes: params.file.size,
    totalBytes: params.file.size,
    percent: 99,
    speedBytesPerSec: speedTracker.sample(params.file.size),
    phase: 'finalizing',
    attempt: 1,
    uploadId,
  });

  let completeErr: unknown;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    if (params.signal?.aborted) {
      throw new DOMException('Upload canceled', 'AbortError');
    }
    if (attempt > 1) {
      await waitForOnlineIfOffline(params.signal);
      await sleepWithAbort(1000 * attempt, params.signal);
    }
    try {
      const token = await getBearerToken(attempt > 1);
      const completeRes = await fetch(`/api/files/uploads/${encodeURIComponent(uploadId)}/complete`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        signal: params.signal,
      });
      const completeData = (await completeRes.json().catch(() => ({}))) as Partial<UploadedFileResponse> & {
        error?: string;
      };
      if (completeRes.ok && completeData.storagePath) {
        params.onProgress({
          loadedBytes: params.file.size,
          totalBytes: params.file.size,
          percent: 100,
          speedBytesPerSec: speedTracker.sample(params.file.size),
          phase: 'finalizing',
          attempt,
          uploadId,
        });
        return completeData as UploadedFileResponse;
      }
      completeErr = new HttpStatusError(
        completeData.error || `Could not finalize upload (HTTP ${completeRes.status}). Tap Retry.`,
        completeRes.status
      );
      if (completeRes.status !== 401 && !isRetryableStatus(completeRes.status)) {
        break;
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err;
      completeErr = err;
    }
  }

  throw completeErr instanceof Error
    ? completeErr
    : new Error('Could not finalize uploaded file. Tap Retry.');
}

export async function createSignedUrl(params: {
  storagePath: string;
  filename: string;
  disposition: 'inline' | 'attachment';
  expiresInSeconds?: number;
}): Promise<SignedUrlResponse> {
  const token = await getBearerToken();
  const res = await fetch('/api/files/sign', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(params),
  });
  const data = (await res.json()) as Partial<SignedUrlResponse> & { error?: string };
  if (!res.ok || !data.url || !data.expiresAt) {
    throw new Error(data.error || 'Could not generate secure document link.');
  }
  return {
    url: data.url,
    expiresAt: data.expiresAt,
    ttlSeconds: data.ttlSeconds ?? 300,
    filename: data.filename || params.filename,
    mimeType: data.mimeType || 'application/octet-stream',
    fileSize: data.fileSize ?? 0,
    fileExtension: (data.fileExtension || 'pdf') as AllowedExtension,
  };
}

/**
 * Triggers a browser-native streaming download via a hidden iframe (never opens a blank tab
 * and avoids buffering huge > 50 MB files in JavaScript memory).
 */
function triggerNativeStreamingDownload(url: string, filename: string): void {
  const isIOS =
    typeof navigator !== 'undefined' &&
    (/iPad|iPhone|iPod/.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));

  if (isIOS) {
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.rel = 'noopener';
    document.body.appendChild(link);
    link.click();
    link.remove();
    return;
  }

  const iframe = document.createElement('iframe');
  iframe.style.display = 'none';
  iframe.setAttribute('aria-hidden', 'true');
  iframe.src = url;
  document.body.appendChild(iframe);
  window.setTimeout(() => {
    iframe.remove();
  }, 60_000);
}

const STREAM_BLOB_LIMIT_BYTES = 50 * 1024 * 1024; // 50 MB threshold

/**
 * Bulletproof Format-Preserving Original File Download:
 * - ALWAYS downloads the exact original binary file from private storage.
 * - NEVER converts images to PDF, NEVER renames JPG to .pdf, NEVER alters MIME type.
 * - Shows real-time download progress for files <= 50 MB and uses browser-native streaming
 *   for very large files (> 50 MB) to avoid RAM copying.
 * - Verifies non-empty, non-error responses so it never opens a blank page or saves corrupted JSON.
 */
export async function downloadOriginalDocument(params: {
  storagePath: string;
  preferredName: string;
  originalFilename: string;
  expectedExtension: AllowedExtension;
  expectedSize?: number;
  onProgress?: (snap: DownloadProgressSnapshot) => void;
  signal?: AbortSignal;
}): Promise<{ filename: string; mimeType: string; fileSize: number }> {
  const safeRequestedName = buildPreservedDownloadFilename(
    params.preferredName,
    params.originalFilename,
    params.expectedExtension
  );

  const signed = await createSignedUrl({
    storagePath: params.storagePath,
    filename: safeRequestedName,
    disposition: 'attachment',
    expiresInSeconds: 600,
  });

  const finalFilename = buildPreservedDownloadFilename(
    signed.filename,
    params.originalFilename,
    signed.fileExtension
  );
  const expectedMime =
    signed.mimeType || EXTENSION_TO_MIME[signed.fileExtension] || 'application/octet-stream';
  const totalBytes = signed.fileSize || params.expectedSize || 0;

  // For very large files (> 50 MB), verify availability via HEAD then use native browser streaming download
  if (totalBytes > STREAM_BLOB_LIMIT_BYTES) {
    const headRes = await fetch(signed.url, {
      method: 'HEAD',
      cache: 'no-store',
      signal: params.signal,
    });
    if (!headRes.ok) {
      throw new Error('Could not verify file for download. Please retry.');
    }
    const headMime = (headRes.headers.get('content-type') || '').toLowerCase();
    const headLen = Number(headRes.headers.get('content-length') || totalBytes);
    if (headMime.includes('application/json') || headMime.includes('text/html') || headLen <= 0) {
      throw new Error('File verification failed. Please retry download.');
    }

    params.onProgress?.({
      loadedBytes: headLen,
      totalBytes: headLen,
      percent: 100,
      indeterminate: true,
    });

    triggerNativeStreamingDownload(signed.url, finalFilename);
    return { filename: finalFilename, mimeType: expectedMime, fileSize: headLen };
  }

  // Standard files (<= 50 MB): stream with live progress & strict integrity validation
  const res = await fetch(signed.url, {
    method: 'GET',
    cache: 'no-store',
    signal: params.signal,
  });

  if (!res.ok) {
    let errMsg = 'Download failed. Please retry.';
    try {
      const errJson = (await res.json()) as { error?: string };
      if (errJson.error) errMsg = errJson.error;
    } catch {
      // ignore
    }
    throw new Error(errMsg);
  }

  const responseMime = (res.headers.get('content-type') || expectedMime).split(';')[0].trim().toLowerCase();
  if (responseMime === 'application/json' || responseMime === 'text/html') {
    throw new Error('Unexpected server response instead of the document file. Please retry.');
  }

  const contentLength = Number(res.headers.get('content-length') || totalBytes || 0);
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
        params.onProgress?.({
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
    throw new Error('Downloaded file was empty. Please retry.');
  }

  params.onProgress?.({
    loadedBytes,
    totalBytes: loadedBytes,
    percent: 100,
  });

  const blobParts: BlobPart[] = chunks.map((c) => {
    const copy = new Uint8Array(c.byteLength);
    copy.set(c);
    return copy.buffer;
  });
  const blob = new Blob(blobParts, { type: responseMime || expectedMime });
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = finalFilename;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 30_000);

  return { filename: finalFilename, mimeType: responseMime || expectedMime, fileSize: loadedBytes };
}

export interface InspectedFileMeta {
  exists: boolean;
  fileSize: number;
  fileExtension: AllowedExtension;
  fileType: string;
}

export async function inspectStoredDocuments(
  storagePaths: string[]
): Promise<Record<string, InspectedFileMeta>> {
  if (storagePaths.length === 0) return {};
  const token = await getBearerToken();
  const res = await fetch('/api/files/inspect', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ storagePaths }),
  });
  if (!res.ok) return {};
  const data = (await res.json()) as { results?: Record<string, InspectedFileMeta> };
  return data.results || {};
}

export async function moveStoredFile(params: {
  fromPath: string;
  toFolderId: string;
}): Promise<{ storagePath: string }> {
  const token = await getBearerToken();
  const res = await fetch('/api/files/move', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(params),
  });
  const data = (await res.json()) as { storagePath?: string; error?: string };
  if (!res.ok || !data.storagePath) {
    throw new Error(data.error || 'Could not move file in private storage.');
  }
  return { storagePath: data.storagePath };
}

export async function deleteStoredFile(storagePath: string): Promise<void> {
  const token = await getBearerToken();
  const res = await fetch('/api/files/object', {
    method: 'DELETE',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ storagePath }),
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error || 'Failed to delete file from private vault.');
  }
}

export async function bulkDeleteStoredFiles(storagePaths: string[]): Promise<void> {
  if (storagePaths.length === 0) return;
  const token = await getBearerToken();
  const res = await fetch('/api/files/bulk-delete', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ storagePaths }),
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error || 'Failed to delete selected files.');
  }
}

export async function downloadBulkZip(
  items: Array<{ storagePath: string; name: string }>
): Promise<void> {
  const token = await getBearerToken();
  const res = await fetch('/api/files/bulk-zip', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ items }),
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error || 'Could not create ZIP archive.');
  }
  const blob = await res.blob();
  if (blob.size === 0) {
    throw new Error('Generated ZIP archive was empty.');
  }
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = `RIKZEN-Documents-${new Date().toISOString().slice(0, 10)}.zip`;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 15_000);
}

export async function purgeAccountStorage(): Promise<void> {
  const token = await getBearerToken();
  const res = await fetch('/api/files/account', {
    method: 'DELETE',
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error || 'Failed to erase stored files.');
  }
}
