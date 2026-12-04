import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Archiver } from 'archiver';
import dotenv from 'dotenv';
import express, { type NextFunction, type Request, type Response } from 'express';
import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';
import multer from 'multer';
import { createServer as createViteServer } from 'vite';
import firebaseConfig from './firebase-applet-config.json' with { type: 'json' };

const require = createRequire(import.meta.url);
const createArchive = require('archiver') as (
  format: 'zip',
  options?: { zlib?: { level?: number } }
) => Archiver;

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const STORAGE_ROOT = path.resolve(__dirname, 'storage', 'rikzen-documents');
const TMP_UPLOAD_ROOT = path.resolve(__dirname, 'storage', '.tmp-uploads');
const MAX_FILE_SIZE_BYTES = 500 * 1024 * 1024; // 500 MB per file (via resumable chunked upload)
const MAX_DIRECT_UPLOAD_BYTES = 25 * 1024 * 1024; // 25 MB single-request fast path
const MAX_CHUNK_BYTES = 8 * 1024 * 1024; // 8 MB max chunk size
const DEFAULT_CHUNK_BYTES = 4 * 1024 * 1024; // 4 MB recommended chunk size
const UPLOAD_SESSION_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours
const TARGET_QUOTA_BYTES = 500 * 1024 * 1024 * 1024; // 500 GB per user

// Server-side HMAC signing secret (falls back to ephemeral 256-bit key in memory)
const SIGNING_SECRET =
  process.env.RIKZEN_SIGNING_SECRET && process.env.RIKZEN_SIGNING_SECRET.trim().length >= 16
    ? process.env.RIKZEN_SIGNING_SECRET.trim()
    : crypto.randomBytes(32).toString('hex');

// Initialize Firebase Admin SDK with projectId ONLY (ID token verification needs no IAM)
const adminApp = getApps().length
  ? getApp()
  : initializeApp({ projectId: firebaseConfig.projectId });
const adminAuth = getAuth(adminApp);

const ALLOWED_EXTENSIONS = new Set([
  'pdf',
  'jpg',
  'jpeg',
  'png',
  'webp',
  'doc',
  'docx',
  'mp4',
  'webm',
  'mov',
]);

const ALLOWED_MIME_TYPES = new Map<string, string[]>([
  ['pdf', ['application/pdf', 'application/x-pdf']],
  ['jpg', ['image/jpeg', 'image/pjpeg', 'image/jpg']],
  ['jpeg', ['image/jpeg', 'image/pjpeg', 'image/jpg']],
  ['png', ['image/png', 'image/x-png']],
  ['webp', ['image/webp']],
  ['doc', ['application/msword']],
  [
    'docx',
    [
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/zip',
      'application/x-zip-compressed',
    ],
  ],
  ['mp4', ['video/mp4']],
  ['webm', ['video/webm']],
  ['mov', ['video/quicktime', 'video/mp4']],
]);

function normalizeDeclaredMime(raw: unknown): string {
  return String(raw || '')
    .split(';')[0]
    .trim()
    .toLowerCase();
}

const EXTENSION_TO_MIME: Record<string, string> = {
  pdf: 'application/pdf',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
};

const SAFE_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;
const SAFE_UPLOAD_ID_REGEX = /^[a-zA-Z0-9_-]{8,96}$/;
const STORAGE_PATH_REGEX =
  /^([a-zA-Z0-9_-]{1,128})\/([a-zA-Z0-9_-]{1,128})\/([a-zA-Z0-9_-]{1,128})\.(pdf|jpg|jpeg|png|webp|doc|docx|mp4|webm|mov)$/;

interface AuthRequest extends Request {
  user?: DecodedIdToken;
}

interface SignedTokenPayload {
  p: string; // storagePath
  fn: string; // safe filename with verified extension
  d: 'inline' | 'attachment';
  exp: number; // unix ms expiry
}

interface ResumableUploadSession {
  uploadId: string;
  uid: string;
  folderId: string;
  documentId: string;
  ext: string;
  canonicalMime: string;
  originalFilename: string;
  totalBytes: number;
  receivedBytes: number;
  partPath: string;
  metaPath: string;
  expiresAt: number;
}

interface UsageCacheEntry {
  bytes: number;
  count: number;
  updatedAt: number;
}

const USAGE_CACHE_TTL_MS = 60_000;
const userUsageCache = new Map<string, UsageCacheEntry>();
const activeUploadSessions = new Map<string, ResumableUploadSession>();

/**
 * Inspects file header magic bytes to determine actual binary format.
 * Ensures an uploaded JPG/PNG/WEBP is NEVER misclassified or served as PDF.
 */
function detectMagicExtension(buffer: Buffer): string | null {
  if (buffer.length < 4) return null;
  if (buffer.length >= 5 && buffer.subarray(0, 5).toString('ascii') === '%PDF-') {
    return 'pdf';
  }
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'jpg';
  }
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'png';
  }
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'webp';
  }
  if (
    buffer.length >= 8 &&
    buffer[0] === 0xd0 &&
    buffer[1] === 0xcf &&
    buffer[2] === 0x11 &&
    buffer[3] === 0xe0
  ) {
    return 'doc';
  }
  if (
    buffer[0] === 0x50 &&
    buffer[1] === 0x4b &&
    (buffer[2] === 0x03 || buffer[2] === 0x05) &&
    (buffer[3] === 0x04 || buffer[3] === 0x06)
  ) {
    return 'docx';
  }
  if (
    buffer.length >= 4 &&
    buffer[0] === 0x1a &&
    buffer[1] === 0x45 &&
    buffer[2] === 0xdf &&
    buffer[3] === 0xa3
  ) {
    return 'webm';
  }
  if (buffer.length >= 12 && buffer.subarray(4, 8).toString('ascii') === 'ftyp') {
    const brand = buffer.subarray(8, 12).toString('ascii');
    if (brand === 'qt  ') return 'mov';
    return 'mp4';
  }
  return null;
}

function validateMagicBytes(buffer: Buffer, ext: string): boolean {
  const detected = detectMagicExtension(buffer);
  if (!detected) return false;
  if (ext === 'jpg' || ext === 'jpeg') return detected === 'jpg';
  if (ext === 'mp4' || ext === 'mov') return detected === 'mp4' || detected === 'mov';
  return detected === ext;
}

async function readFileHeaderBytes(filePath: string, length = 32): Promise<Buffer> {
  const fh = await fsp.open(filePath, 'r');
  try {
    const buf = Buffer.alloc(length);
    const { bytesRead } = await fh.read(buf, 0, length, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
}

/**
 * Resolves the authoritative extension and MIME type of a stored file by checking
 * its actual binary header first, preserving jpeg vs jpg when declared.
 */
async function resolveAuthoritativeFileFormat(
  absPath: string,
  pathExt: string
): Promise<{ ext: string; mime: string }> {
  const normalizedPathExt = pathExt.toLowerCase();
  try {
    const header = await readFileHeaderBytes(absPath, 32);
    const detected = detectMagicExtension(header);
    if (detected) {
      if (detected === 'jpg' && normalizedPathExt === 'jpeg') {
        return { ext: 'jpeg', mime: 'image/jpeg' };
      }
      if ((detected === 'mp4' || detected === 'mov') && (normalizedPathExt === 'mp4' || normalizedPathExt === 'mov')) {
        return { ext: normalizedPathExt, mime: EXTENSION_TO_MIME[normalizedPathExt] };
      }
      return {
        ext: detected,
        mime: EXTENSION_TO_MIME[detected] || 'application/octet-stream',
      };
    }
  } catch {
    // Fall back to storage path extension
  }
  return {
    ext: normalizedPathExt,
    mime: EXTENSION_TO_MIME[normalizedPathExt] || 'application/octet-stream',
  };
}

/**
 * Sanitizes a download filename and ALWAYS enforces the true original extension.
 * Strips conflicting known extensions (e.g., if display name is "Aadhaar.pdf" for a JPG -> "Aadhaar.jpg").
 */
function sanitizeDownloadFilename(name: string, ext: string): string {
  const cleanExt = ext.toLowerCase().replace(/^\./, '');
  let base = name
    .replace(/[\r\n"/\\<>:*?|]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180);

  if (!base) {
    return `document.${cleanExt}`;
  }

  const lastDot = base.lastIndexOf('.');
  if (lastDot > 0) {
    const trailing = base.slice(lastDot + 1).toLowerCase();
    if (ALLOWED_EXTENSIONS.has(trailing)) {
      base = base.slice(0, lastDot).trim();
    }
  }

  return `${base || 'document'}.${cleanExt}`;
}

function resolveConfinedPath(storagePath: string, expectedUid?: string): {
  absPath: string;
  uid: string;
  folderId: string;
  docId: string;
  ext: string;
} | null {
  const match = STORAGE_PATH_REGEX.exec(storagePath);
  if (!match) return null;
  const [, uid, folderId, docId, ext] = match;
  if (expectedUid && uid !== expectedUid) return null;

  const userRoot = path.resolve(STORAGE_ROOT, uid);
  if (!userRoot.startsWith(STORAGE_ROOT + path.sep)) return null;

  const absPath = path.resolve(STORAGE_ROOT, uid, folderId, `${docId}.${ext}`);
  if (!absPath.startsWith(userRoot + path.sep)) return null;

  return { absPath, uid, folderId, docId, ext };
}

function resolveTmpUploadPaths(uid: string, uploadId: string): {
  userTmpDir: string;
  partPath: string;
  metaPath: string;
} | null {
  if (!SAFE_ID_REGEX.test(uid) || !SAFE_UPLOAD_ID_REGEX.test(uploadId)) return null;
  const userTmpDir = path.resolve(TMP_UPLOAD_ROOT, uid);
  if (!userTmpDir.startsWith(TMP_UPLOAD_ROOT + path.sep)) return null;
  const partPath = path.resolve(userTmpDir, `${uploadId}.part`);
  const metaPath = path.resolve(userTmpDir, `${uploadId}.json`);
  if (!partPath.startsWith(userTmpDir + path.sep) || !metaPath.startsWith(userTmpDir + path.sep)) {
    return null;
  }
  return { userTmpDir, partPath, metaPath };
}

async function moveFileAcrossDevices(src: string, dest: string): Promise<void> {
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  try {
    await fsp.rename(src, dest);
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException)?.code === 'EXDEV') {
      await fsp.copyFile(src, dest);
      await fsp.unlink(src);
    } else {
      throw err;
    }
  }
  await fsp.chmod(dest, 0o600).catch(() => {});
}

async function loadUploadSession(uid: string, uploadId: string): Promise<ResumableUploadSession | null> {
  const cached = activeUploadSessions.get(uploadId);
  if (cached) {
    if (cached.uid !== uid) return null;
    if (Date.now() > cached.expiresAt) {
      await cleanupUploadSession(cached);
      return null;
    }
    return cached;
  }

  const paths = resolveTmpUploadPaths(uid, uploadId);
  if (!paths) return null;

  try {
    const raw = await fsp.readFile(paths.metaPath, 'utf8');
    const parsed = JSON.parse(raw) as ResumableUploadSession;
    if (parsed.uid !== uid || parsed.uploadId !== uploadId) return null;
    if (Date.now() > parsed.expiresAt) {
      await cleanupUploadSession(parsed);
      return null;
    }
    try {
      const st = await fsp.stat(paths.partPath);
      parsed.receivedBytes = st.size;
    } catch {
      parsed.receivedBytes = 0;
    }
    parsed.partPath = paths.partPath;
    parsed.metaPath = paths.metaPath;
    activeUploadSessions.set(uploadId, parsed);
    return parsed;
  } catch {
    return null;
  }
}

async function cleanupUploadSession(session: ResumableUploadSession): Promise<void> {
  activeUploadSessions.delete(session.uploadId);
  await Promise.all([
    fsp.unlink(session.partPath).catch(() => {}),
    fsp.unlink(session.metaPath).catch(() => {}),
  ]);
}

async function cleanupStaleTempUploads(): Promise<void> {
  const now = Date.now();
  try {
    const uidDirs = await fsp.readdir(TMP_UPLOAD_ROOT, { withFileTypes: true });
    for (const dir of uidDirs) {
      if (!dir.isDirectory()) continue;
      const fullDir = path.resolve(TMP_UPLOAD_ROOT, dir.name);
      if (!fullDir.startsWith(TMP_UPLOAD_ROOT + path.sep)) continue;
      const entries = await fsp.readdir(fullDir, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        const fullFile = path.resolve(fullDir, entry.name);
        if (!fullFile.startsWith(fullDir + path.sep)) continue;
        const st = await fsp.stat(fullFile).catch(() => null);
        if (st && now - st.mtimeMs > UPLOAD_SESSION_TTL_MS) {
          await fsp.unlink(fullFile).catch(() => {});
        }
      }
    }
  } catch {
    // Ignore if tmp dir does not exist yet
  }
}

interface ServerStorageSummary {
  usedBytes: number;
  targetQuotaBytes: number;
  effectiveQuotaBytes: number;
  remainingBytes: number;
  capacityLimited: boolean;
  fileCount: number;
}

async function walkUserDirSize(dirPath: string, rootBoundary: string): Promise<{ bytes: number; count: number }> {
  let bytes = 0;
  let count = 0;
  let entries: fs.Dirent[];
  try {
    entries = await fsp.readdir(dirPath, { withFileTypes: true });
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return { bytes: 0, count: 0 };
    }
    throw err;
  }

  for (const entry of entries) {
    const full = path.resolve(dirPath, entry.name);
    if (!full.startsWith(rootBoundary + path.sep)) continue;
    if (entry.isDirectory()) {
      const sub = await walkUserDirSize(full, rootBoundary);
      bytes += sub.bytes;
      count += sub.count;
    } else if (entry.isFile()) {
      try {
        const st = await fsp.stat(full);
        bytes += st.size;
        count += 1;
      } catch {
        // File removed concurrently
      }
    }
  }
  return { bytes, count };
}

async function getUserDiskUsage(uid: string, forceRefresh = false): Promise<{ bytes: number; count: number }> {
  const now = Date.now();
  const cached = userUsageCache.get(uid);
  if (!forceRefresh && cached && now - cached.updatedAt < USAGE_CACHE_TTL_MS) {
    return { bytes: cached.bytes, count: cached.count };
  }

  const userRoot = path.resolve(STORAGE_ROOT, uid);
  if (!userRoot.startsWith(STORAGE_ROOT + path.sep)) {
    throw new Error('Invalid user storage directory.');
  }

  const fresh = await walkUserDirSize(userRoot, userRoot);
  userUsageCache.set(uid, { bytes: fresh.bytes, count: fresh.count, updatedAt: now });
  return fresh;
}

function adjustUserUsageCache(uid: string, deltaBytes: number, deltaCount: number): void {
  const cached = userUsageCache.get(uid);
  if (!cached) return;
  cached.bytes = Math.max(0, cached.bytes + deltaBytes);
  cached.count = Math.max(0, cached.count + deltaCount);
  cached.updatedAt = Date.now();
}

async function computeUserStorageSummary(uid: string, forceRefresh = false): Promise<ServerStorageSummary> {
  const { bytes: usedBytes, count: fileCount } = await getUserDiskUsage(uid, forceRefresh);

  // Inspect actual host volume available capacity so we never falsely promise unavailable space
  let volumeAvailBytes = TARGET_QUOTA_BYTES;
  try {
    const fsStats = await fsp.statfs(STORAGE_ROOT);
    const avail = Number(fsStats.bavail) * Number(fsStats.bsize);
    if (Number.isFinite(avail) && avail >= 0) {
      volumeAvailBytes = avail;
    }
  } catch {
    // Fallback if statfs is unsupported in a host runtime
  }

  const maxSupportedBytes = usedBytes + volumeAvailBytes;
  const effectiveQuotaBytes = Math.min(TARGET_QUOTA_BYTES, maxSupportedBytes);
  const remainingBytes = Math.max(0, effectiveQuotaBytes - usedBytes);
  const capacityLimited = effectiveQuotaBytes < TARGET_QUOTA_BYTES;

  return {
    usedBytes,
    targetQuotaBytes: TARGET_QUOTA_BYTES,
    effectiveQuotaBytes,
    remainingBytes,
    capacityLimited,
    fileCount,
  };
}

function createSignedToken(payload: SignedTokenPayload): string {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', SIGNING_SECRET)
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

function verifySignedToken(token: string): SignedTokenPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, providedSig] = parts;
  if (!encoded || !providedSig) return null;

  const expectedSig = crypto
    .createHmac('sha256', SIGNING_SECRET)
    .update(encoded)
    .digest('base64url');

  const a = Buffer.from(providedSig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as SignedTokenPayload;
    if (
      typeof parsed.p !== 'string' ||
      typeof parsed.fn !== 'string' ||
      (parsed.d !== 'inline' && parsed.d !== 'attachment') ||
      typeof parsed.exp !== 'number'
    ) {
      return null;
    }
    if (Date.now() > parsed.exp) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

async function requireAuth(req: AuthRequest, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    res.status(401).json({ error: 'Authentication token is missing' });
    return;
  }

  try {
    const decoded = await adminAuth.verifyIdToken(token);
    if (!decoded.uid || !SAFE_ID_REGEX.test(decoded.uid)) {
      res.status(403).json({ error: 'Invalid user identity' });
      return;
    }
    req.user = decoded;
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired authentication session' });
  }
}

// Disk-backed multer for direct single-request fast uploads (avoids buffering files in RAM)
const directUploadStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    fs.mkdir(TMP_UPLOAD_ROOT, { recursive: true }, (err) => {
      cb(err, TMP_UPLOAD_ROOT);
    });
  },
  filename: (_req, _file, cb) => {
    cb(null, `direct_${crypto.randomBytes(16).toString('hex')}.tmp`);
  },
});

const upload = multer({
  storage: directUploadStorage,
  limits: {
    fileSize: MAX_DIRECT_UPLOAD_BYTES,
    files: 1,
  },
});

const rawChunkParser = express.raw({
  type: 'application/octet-stream',
  limit: MAX_CHUNK_BYTES + 1024,
});

async function startServer() {
  await fsp.mkdir(STORAGE_ROOT, { recursive: true });
  await fsp.mkdir(TMP_UPLOAD_ROOT, { recursive: true });
  void cleanupStaleTempUploads();

  // Periodic background sweep for abandoned partial uploads
  const sweepTimer = setInterval(() => {
    void cleanupStaleTempUploads();
  }, 30 * 60 * 1000);
  sweepTimer.unref?.();

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));

  // Basic security headers for API responses
  app.use('/api', (_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Cache-Control', 'private, no-store, no-cache, must-revalidate, max-age=0');
    next();
  });

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', service: 'rikzen-document-vault' });
  });

  // Real-time verified per-user storage usage & host capacity summary
  app.get('/api/storage/summary', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
      const summary = await computeUserStorageSummary(req.user!.uid, true);
      res.json(summary);
    } catch (err) {
      console.error('Storage summary error:', err);
      res.status(500).json({ error: 'Unable to verify storage capacity.' });
    }
  });

  // ---------------------------------------------------------------------------
  // RESUMABLE CHUNKED UPLOAD PROTOCOL (for large files, slow mobile networks, & resume)
  // ---------------------------------------------------------------------------
  app.post('/api/files/uploads/init', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
      const uid = req.user!.uid;
      if (req.user!.email_verified !== true) {
        res.status(403).json({ error: 'Verified Google email required to upload files.' });
        return;
      }

      const folderId = String(req.body?.folderId || '').trim();
      const documentId = String(req.body?.documentId || '').trim();
      const originalFilename = String(req.body?.originalFilename || '').trim();
      const fileSize = Number(req.body?.fileSize);
      const declaredMime = normalizeDeclaredMime(req.body?.fileType);

      if (!SAFE_ID_REGEX.test(folderId) || !SAFE_ID_REGEX.test(documentId)) {
        res.status(400).json({ error: 'Invalid folder or document identifier.' });
        return;
      }
      if (!Number.isFinite(fileSize) || fileSize <= 0 || fileSize > MAX_FILE_SIZE_BYTES) {
        res.status(413).json({
          error: `File size must be between 1 byte and ${Math.round(MAX_FILE_SIZE_BYTES / (1024 * 1024))} MB.`,
        });
        return;
      }

      const rawExt = path.extname(originalFilename).replace(/^\./, '').toLowerCase();
      if (!ALLOWED_EXTENSIONS.has(rawExt)) {
        res.status(400).json({
          error: 'Unsupported format. Allowed: PDF, JPG, JPEG, PNG, WEBP, DOC, DOCX, MP4, WEBM, MOV.',
        });
        return;
      }

      const allowedMimes = ALLOWED_MIME_TYPES.get(rawExt) || [];
      if (
        declaredMime &&
        declaredMime !== 'application/octet-stream' &&
        declaredMime !== 'binary/octet-stream' &&
        !allowedMimes.includes(declaredMime)
      ) {
        res.status(400).json({
          error: `File MIME type (${declaredMime}) does not match .${rawExt} extension.`,
        });
        return;
      }

      const summary = await computeUserStorageSummary(uid);
      if (summary.usedBytes + fileSize > summary.effectiveQuotaBytes) {
        res.status(413).json({ error: 'Upload exceeds your remaining account storage quota.' });
        return;
      }

      const uploadId = `up_${crypto.randomBytes(16).toString('hex')}`;
      const paths = resolveTmpUploadPaths(uid, uploadId);
      if (!paths) {
        res.status(400).json({ error: 'Could not initialize upload session.' });
        return;
      }

      await fsp.mkdir(paths.userTmpDir, { recursive: true });
      await fsp.writeFile(paths.partPath, Buffer.alloc(0), { mode: 0o600 });

      const session: ResumableUploadSession = {
        uploadId,
        uid,
        folderId,
        documentId,
        ext: rawExt,
        canonicalMime: EXTENSION_TO_MIME[rawExt],
        originalFilename: sanitizeDownloadFilename(originalFilename, rawExt),
        totalBytes: Math.round(fileSize),
        receivedBytes: 0,
        partPath: paths.partPath,
        metaPath: paths.metaPath,
        expiresAt: Date.now() + UPLOAD_SESSION_TTL_MS,
      };

      await fsp.writeFile(paths.metaPath, JSON.stringify(session), { mode: 0o600 });
      activeUploadSessions.set(uploadId, session);

      res.status(201).json({
        uploadId,
        chunkSize: DEFAULT_CHUNK_BYTES,
        receivedBytes: 0,
        totalBytes: session.totalBytes,
        expiresAt: new Date(session.expiresAt).toISOString(),
      });
    } catch (err) {
      console.error('Resumable init error:', err);
      res.status(500).json({ error: 'Failed to initialize resumable upload.' });
    }
  });

  app.get('/api/files/uploads/:uploadId', requireAuth, async (req: AuthRequest, res: Response) => {
    const uid = req.user!.uid;
    const uploadId = String(req.params.uploadId || '').trim();
    const session = await loadUploadSession(uid, uploadId);
    if (!session) {
      res.status(404).json({ error: 'Upload session not found or expired.' });
      return;
    }

    try {
      const st = await fsp.stat(session.partPath);
      session.receivedBytes = st.size;
    } catch {
      session.receivedBytes = 0;
    }

    res.json({
      uploadId: session.uploadId,
      receivedBytes: session.receivedBytes,
      totalBytes: session.totalBytes,
      expiresAt: new Date(session.expiresAt).toISOString(),
    });
  });

  app.patch(
    '/api/files/uploads/:uploadId',
    requireAuth,
    rawChunkParser,
    async (req: AuthRequest, res: Response) => {
      try {
        const uid = req.user!.uid;
        const uploadId = String(req.params.uploadId || '').trim();
        const session = await loadUploadSession(uid, uploadId);
        if (!session) {
          res.status(404).json({ error: 'Upload session not found or expired.' });
          return;
        }

        const chunk = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        if (chunk.length === 0) {
          res.status(400).json({ error: 'Empty upload chunk.' });
          return;
        }
        if (chunk.length > MAX_CHUNK_BYTES) {
          res.status(413).json({ error: 'Chunk exceeds maximum chunk size.' });
          return;
        }

        const offsetHeader = Number(req.headers['x-upload-offset']);
        if (!Number.isInteger(offsetHeader) || offsetHeader < 0) {
          res.status(400).json({ error: 'Missing or invalid X-Upload-Offset header.' });
          return;
        }

        const st = await fsp.stat(session.partPath).catch(() => null);
        const currentDiskOffset = st ? st.size : 0;
        session.receivedBytes = currentDiskOffset;

        if (offsetHeader !== currentDiskOffset) {
          res.status(409).json({
            error: 'Upload offset mismatch. Resume from server offset.',
            receivedBytes: currentDiskOffset,
            totalBytes: session.totalBytes,
          });
          return;
        }

        if (offsetHeader + chunk.length > session.totalBytes) {
          res.status(413).json({ error: 'Chunk exceeds declared file size.' });
          return;
        }

        // Fail fast on the very first chunk if magic bytes don't match the declared format
        if (offsetHeader === 0 && chunk.length >= 12) {
          if (!validateMagicBytes(chunk.subarray(0, 32), session.ext)) {
            await cleanupUploadSession(session);
            res.status(400).json({
              error: 'File content failed integrity verification for the declared file format.',
            });
            return;
          }
        }

        const fh = await fsp.open(session.partPath, 'r+');
        try {
          await fh.write(chunk, 0, chunk.length, offsetHeader);
        } finally {
          await fh.close();
        }

        session.receivedBytes = offsetHeader + chunk.length;
        session.expiresAt = Date.now() + UPLOAD_SESSION_TTL_MS;

        res.json({
          uploadId: session.uploadId,
          receivedBytes: session.receivedBytes,
          totalBytes: session.totalBytes,
        });
      } catch (err) {
        console.error('Resumable chunk error:', err);
        res.status(500).json({ error: 'Failed to store upload chunk.' });
      }
    }
  );

  app.post('/api/files/uploads/:uploadId/complete', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
      const uid = req.user!.uid;
      const uploadId = String(req.params.uploadId || '').trim();
      const session = await loadUploadSession(uid, uploadId);
      if (!session) {
        res.status(404).json({ error: 'Upload session not found or expired.' });
        return;
      }

      const st = await fsp.stat(session.partPath).catch(() => null);
      if (!st || st.size !== session.totalBytes) {
        res.status(400).json({
          error: 'Upload is incomplete. Resume remaining chunks before completing.',
          receivedBytes: st?.size ?? 0,
          totalBytes: session.totalBytes,
        });
        return;
      }

      const header = await readFileHeaderBytes(session.partPath, 32);
      if (!validateMagicBytes(header, session.ext)) {
        await cleanupUploadSession(session);
        res.status(400).json({
          error: 'File content failed integrity verification for the declared file format.',
        });
        return;
      }

      const storagePath = `${uid}/${session.folderId}/${session.documentId}.${session.ext}`;
      const resolved = resolveConfinedPath(storagePath, uid);
      if (!resolved) {
        await cleanupUploadSession(session);
        res.status(400).json({ error: 'Invalid storage path.' });
        return;
      }

      const currentSummary = await computeUserStorageSummary(uid);
      if (currentSummary.usedBytes + st.size > currentSummary.effectiveQuotaBytes) {
        await cleanupUploadSession(session);
        res.status(413).json({ error: 'Upload exceeds your remaining account storage quota.' });
        return;
      }

      await moveFileAcrossDevices(session.partPath, resolved.absPath);
      activeUploadSessions.delete(session.uploadId);
      await fsp.unlink(session.metaPath).catch(() => {});

      adjustUserUsageCache(uid, st.size, 1);
      const nextUsedBytes = currentSummary.usedBytes + st.size;
      const nextSummary: ServerStorageSummary = {
        ...currentSummary,
        usedBytes: nextUsedBytes,
        remainingBytes: Math.max(0, currentSummary.effectiveQuotaBytes - nextUsedBytes),
        fileCount: currentSummary.fileCount + 1,
      };

      res.status(201).json({
        storagePath,
        fileSize: st.size,
        fileType: session.canonicalMime,
        fileExtension: session.ext,
        originalFilename: session.originalFilename,
        storageSummary: nextSummary,
      });
    } catch (err) {
      console.error('Resumable complete error:', err);
      res.status(500).json({ error: 'Failed to finalize uploaded file.' });
    }
  });

  app.delete('/api/files/uploads/:uploadId', requireAuth, async (req: AuthRequest, res: Response) => {
    const uid = req.user!.uid;
    const uploadId = String(req.params.uploadId || '').trim();
    const session = await loadUploadSession(uid, uploadId);
    if (session) {
      await cleanupUploadSession(session);
    }
    res.json({ canceled: true });
  });

  // ---------------------------------------------------------------------------
  // FAST SINGLE-REQUEST DIRECT UPLOAD (for small/medium files <= 25 MB, disk-streamed)
  // ---------------------------------------------------------------------------
  app.post(
    '/api/files/upload',
    requireAuth,
    (req: AuthRequest, res: Response, next: NextFunction) => {
      upload.single('file')(req, res, (err) => {
        if (err) {
          if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
            res.status(413).json({
              error: 'Use resumable chunked upload for files over 25 MB.',
            });
            return;
          }
          res.status(400).json({ error: err.message || 'Upload parsing failed.' });
          return;
        }
        next();
      });
    },
    async (req: AuthRequest, res: Response) => {
      const tempPath = req.file?.path;
      const cleanupTemp = async () => {
        if (tempPath) {
          await fsp.unlink(tempPath).catch(() => {});
        }
      };

      try {
        const uid = req.user!.uid;
        if (req.user!.email_verified !== true) {
          await cleanupTemp();
          res.status(403).json({ error: 'Verified Google email required to upload files.' });
          return;
        }

        const file = req.file;
        const folderId = String(req.body?.folderId || '').trim();
        const documentId = String(req.body?.documentId || '').trim();

        if (!file || !tempPath) {
          res.status(400).json({ error: 'No file attached.' });
          return;
        }
        if (!SAFE_ID_REGEX.test(folderId) || !SAFE_ID_REGEX.test(documentId)) {
          await cleanupTemp();
          res.status(400).json({ error: 'Invalid folder or document identifier.' });
          return;
        }
        if (file.size === 0) {
          await cleanupTemp();
          res.status(400).json({ error: 'Cannot upload an empty (0-byte) file.' });
          return;
        }

        const rawExt = path.extname(file.originalname || '').replace(/^\./, '').toLowerCase();
        if (!ALLOWED_EXTENSIONS.has(rawExt)) {
          await cleanupTemp();
          res.status(400).json({
            error: 'Unsupported format. Allowed: PDF, JPG, JPEG, PNG, WEBP, DOC, DOCX, MP4, WEBM, MOV.',
          });
          return;
        }

        const allowedMimes = ALLOWED_MIME_TYPES.get(rawExt) || [];
        const canonicalMime = EXTENSION_TO_MIME[rawExt];
        const declaredMime = normalizeDeclaredMime(file.mimetype);
        if (
          declaredMime &&
          declaredMime !== 'application/octet-stream' &&
          declaredMime !== 'binary/octet-stream' &&
          !allowedMimes.includes(declaredMime)
        ) {
          await cleanupTemp();
          res.status(400).json({
            error: `File MIME type (${declaredMime}) does not match .${rawExt} extension.`,
          });
          return;
        }

        const header = await readFileHeaderBytes(tempPath, 32);
        if (!validateMagicBytes(header, rawExt)) {
          await cleanupTemp();
          res.status(400).json({
            error: 'File content failed integrity verification for the declared file format.',
          });
          return;
        }

        const storagePath = `${uid}/${folderId}/${documentId}.${rawExt}`;
        const resolved = resolveConfinedPath(storagePath, uid);
        if (!resolved) {
          await cleanupTemp();
          res.status(400).json({ error: 'Invalid storage path.' });
          return;
        }

        const currentSummary = await computeUserStorageSummary(uid);
        if (currentSummary.usedBytes + file.size > currentSummary.effectiveQuotaBytes) {
          await cleanupTemp();
          res.status(413).json({
            error: 'Upload exceeds your remaining account storage quota.',
          });
          return;
        }

        await moveFileAcrossDevices(tempPath, resolved.absPath);
        adjustUserUsageCache(uid, file.size, 1);

        const nextUsedBytes = currentSummary.usedBytes + file.size;
        const nextSummary: ServerStorageSummary = {
          ...currentSummary,
          usedBytes: nextUsedBytes,
          remainingBytes: Math.max(0, currentSummary.effectiveQuotaBytes - nextUsedBytes),
          fileCount: currentSummary.fileCount + 1,
        };

        res.status(201).json({
          storagePath,
          fileSize: file.size,
          fileType: canonicalMime,
          fileExtension: rawExt,
          originalFilename: sanitizeDownloadFilename(file.originalname, rawExt),
          storageSummary: nextSummary,
        });
      } catch (err) {
        await cleanupTemp();
        console.error('Upload error:', err);
        res.status(500).json({ error: 'Failed to store document securely.' });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // METADATA VERIFICATION & SAFE REPAIR INSPECTION (does NOT modify stored files)
  // ---------------------------------------------------------------------------
  app.post('/api/files/inspect', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
      const uid = req.user!.uid;
      const paths = Array.isArray(req.body?.storagePaths) ? req.body.storagePaths : [];
      if (paths.length > 100) {
        res.status(400).json({ error: 'Too many files in a single inspection batch.' });
        return;
      }

      const results: Record<
        string,
        { exists: boolean; fileSize: number; fileExtension: string; fileType: string }
      > = {};

      for (const rawPath of paths) {
        if (typeof rawPath !== 'string') continue;
        const trimmed = rawPath.trim();
        const resolved = resolveConfinedPath(trimmed, uid);
        if (!resolved) continue;

        try {
          const st = await fsp.stat(resolved.absPath);
          const actual = await resolveAuthoritativeFileFormat(resolved.absPath, resolved.ext);
          results[trimmed] = {
            exists: true,
            fileSize: st.size,
            fileExtension: actual.ext,
            fileType: actual.mime,
          };
        } catch {
          results[trimmed] = {
            exists: false,
            fileSize: 0,
            fileExtension: resolved.ext,
            fileType: EXTENSION_TO_MIME[resolved.ext] || 'application/octet-stream',
          };
        }
      }

      res.json({ results });
    } catch (err) {
      console.error('Inspect metadata error:', err);
      res.status(500).json({ error: 'Failed to inspect document metadata.' });
    }
  });

  // ---------------------------------------------------------------------------
  // SIGNED URL GENERATION (verifies actual stored binary format, preserves original ext & MIME)
  // ---------------------------------------------------------------------------
  app.post('/api/files/sign', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
      const uid = req.user!.uid;
      const storagePath = String(req.body?.storagePath || '').trim();
      const filename = String(req.body?.filename || 'document').trim();
      const disposition = req.body?.disposition === 'attachment' ? 'attachment' : 'inline';
      const requestedSeconds = Number(req.body?.expiresInSeconds || 300);
      const ttlSeconds = Math.max(
        60,
        Math.min(86400, Number.isFinite(requestedSeconds) ? requestedSeconds : 300)
      );

      const resolved = resolveConfinedPath(storagePath, uid);
      if (!resolved) {
        res.status(403).json({ error: 'Access denied to the requested file.' });
        return;
      }

      let stat: fs.Stats;
      try {
        stat = await fsp.stat(resolved.absPath);
      } catch {
        res.status(404).json({ error: 'Document file not found in private vault.' });
        return;
      }

      if (stat.size <= 0) {
        res.status(422).json({ error: 'Stored file is empty or corrupted.' });
        return;
      }

      // Inspect actual binary format so an image is NEVER signed or downloaded with .pdf or application/pdf
      const actualFormat = await resolveAuthoritativeFileFormat(resolved.absPath, resolved.ext);
      const safeName = sanitizeDownloadFilename(filename, actualFormat.ext);
      const exp = Date.now() + ttlSeconds * 1000;

      const token = createSignedToken({
        p: storagePath,
        fn: safeName,
        d: disposition,
        exp,
      });

      // Include URL-encoded filename with true extension in the path for mobile & desktop browser compatibility
      res.json({
        url: `/api/files/signed/${token}/${encodeURIComponent(safeName)}`,
        expiresAt: new Date(exp).toISOString(),
        ttlSeconds,
        filename: safeName,
        mimeType: actualFormat.mime,
        fileSize: stat.size,
        fileExtension: actualFormat.ext,
      });
    } catch (err) {
      console.error('Sign URL error:', err);
      res.status(500).json({ error: 'Failed to generate temporary secure link.' });
    }
  });

  // ---------------------------------------------------------------------------
  // STREAMING SIGNED DOWNLOAD & PREVIEW HANDLER (GET + HEAD + HTTP Range Support)
  // ---------------------------------------------------------------------------
  const handleSignedFileRequest = async (req: Request, res: Response) => {
    try {
      const token = String(req.params.token || '');
      const payload = verifySignedToken(token);
      if (!payload) {
        res.status(403).json({ error: 'This secure document link is invalid or has expired.' });
        return;
      }

      const resolved = resolveConfinedPath(payload.p);
      if (!resolved) {
        res.status(403).json({ error: 'Invalid file reference.' });
        return;
      }

      let stat: fs.Stats;
      try {
        stat = await fsp.stat(resolved.absPath);
      } catch {
        res.status(404).json({ error: 'Document file no longer exists.' });
        return;
      }

      if (stat.size <= 0) {
        res.status(422).json({ error: 'Document file is empty or corrupted.' });
        return;
      }

      // Always verify actual binary format so Content-Type & filename extension strictly match raw file bytes
      const actualFormat = await resolveAuthoritativeFileFormat(resolved.absPath, resolved.ext);
      const finalFilename = sanitizeDownloadFilename(payload.fn, actualFormat.ext);
      const encodedFilename = encodeURIComponent(finalFilename).replace(
        /[!'()*]/g,
        (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
      );
      const asciiFallback =
        finalFilename
          .replace(/[^\x20-\x7E]/g, '_')
          .replace(/["\\;]/g, '_') || `document.${actualFormat.ext}`;

      res.setHeader('Content-Type', actualFormat.mime);
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader(
        'Content-Disposition',
        `${payload.d}; filename="${asciiFallback}"; filename*=UTF-8''${encodedFilename}`
      );
      res.setHeader('Cache-Control', 'private, no-store, no-cache, must-revalidate, max-age=0');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('X-Content-Type-Options', 'nosniff');

      if (req.method === 'HEAD') {
        res.setHeader('Content-Length', String(stat.size));
        res.status(200).end();
        return;
      }

      const rangeHeader = req.headers.range;
      if (rangeHeader && rangeHeader.startsWith('bytes=')) {
        const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
        if (!match) {
          res.status(416).setHeader('Content-Range', `bytes */${stat.size}`).end();
          return;
        }
        const startStr = match[1];
        const endStr = match[2];
        let start = startStr ? Number.parseInt(startStr, 10) : 0;
        let end = endStr ? Number.parseInt(endStr, 10) : stat.size - 1;

        if (!startStr && endStr) {
          const suffixLen = Number.parseInt(endStr, 10);
          start = Math.max(0, stat.size - suffixLen);
          end = stat.size - 1;
        }

        if (
          !Number.isInteger(start) ||
          !Number.isInteger(end) ||
          start < 0 ||
          end >= stat.size ||
          start > end
        ) {
          res.status(416).setHeader('Content-Range', `bytes */${stat.size}`).end();
          return;
        }

        res.status(206);
        res.setHeader('Content-Range', `bytes ${start}-${end}/${stat.size}`);
        res.setHeader('Content-Length', String(end - start + 1));

        const stream = fs.createReadStream(resolved.absPath, {
          start,
          end,
          highWaterMark: 256 * 1024,
        });
        stream.on('error', () => {
          if (!res.headersSent) res.status(500).end();
        });
        stream.pipe(res);
        return;
      }

      res.setHeader('Content-Length', String(stat.size));
      const stream = fs.createReadStream(resolved.absPath, { highWaterMark: 256 * 1024 });
      stream.on('error', () => {
        if (!res.headersSent) {
          res.status(500).end();
        }
      });
      stream.pipe(res);
    } catch (err) {
      console.error('Signed stream error:', err);
      if (!res.headersSent) {
        res.status(500).json({ error: 'Failed to stream document.' });
      }
    }
  };

  app.head('/api/files/signed/:token', handleSignedFileRequest);
  app.get('/api/files/signed/:token', handleSignedFileRequest);
  app.head('/api/files/signed/:token/:downloadName', handleSignedFileRequest);
  app.get('/api/files/signed/:token/:downloadName', handleSignedFileRequest);

  // Move a physical file when moving a document to another folder
  app.post('/api/files/move', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
      const uid = req.user!.uid;
      const fromPath = String(req.body?.fromPath || '').trim();
      const toFolderId = String(req.body?.toFolderId || '').trim();

      const src = resolveConfinedPath(fromPath, uid);
      if (!src || !SAFE_ID_REGEX.test(toFolderId)) {
        res.status(403).json({ error: 'Invalid source or destination path.' });
        return;
      }

      const nextStoragePath = `${uid}/${toFolderId}/${src.docId}.${src.ext}`;
      const dest = resolveConfinedPath(nextStoragePath, uid);
      if (!dest) {
        res.status(400).json({ error: 'Invalid destination path.' });
        return;
      }

      if (src.absPath !== dest.absPath) {
        try {
          await moveFileAcrossDevices(src.absPath, dest.absPath);
        } catch (err: unknown) {
          if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
            res.status(404).json({ error: 'Source file not found in vault.' });
            return;
          }
          throw err;
        }
      }

      res.json({ storagePath: nextStoragePath });
    } catch (err) {
      console.error('Move file error:', err);
      res.status(500).json({ error: 'Failed to move file in private vault.' });
    }
  });

  // Permanently delete a single physical file
  app.delete('/api/files/object', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
      const uid = req.user!.uid;
      const storagePath = String(req.body?.storagePath || '').trim();
      const resolved = resolveConfinedPath(storagePath, uid);
      if (!resolved) {
        res.status(403).json({ error: 'Access denied.' });
        return;
      }

      let removedSize = 0;
      try {
        const st = await fsp.stat(resolved.absPath);
        removedSize = st.size;
        await fsp.unlink(resolved.absPath);
        adjustUserUsageCache(uid, -removedSize, -1);
      } catch (err: unknown) {
        if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
          throw err;
        }
      }

      res.json({ deleted: true });
    } catch (err) {
      console.error('Delete file error:', err);
      res.status(500).json({ error: 'Failed to delete file permanently.' });
    }
  });

  // Permanently delete multiple physical files
  app.post('/api/files/bulk-delete', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
      const uid = req.user!.uid;
      const paths = Array.isArray(req.body?.storagePaths) ? req.body.storagePaths : [];
      if (paths.length > 200) {
        res.status(400).json({ error: 'Too many files in a single delete batch.' });
        return;
      }

      let removedBytes = 0;
      let removedCount = 0;

      for (const p of paths) {
        if (typeof p !== 'string') continue;
        const resolved = resolveConfinedPath(p.trim(), uid);
        if (!resolved) {
          res.status(403).json({ error: 'Unauthorized path in batch.' });
          return;
        }
        try {
          const st = await fsp.stat(resolved.absPath);
          await fsp.unlink(resolved.absPath);
          removedBytes += st.size;
          removedCount += 1;
        } catch (err: unknown) {
          if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
            throw err;
          }
        }
      }

      if (removedCount > 0) {
        adjustUserUsageCache(uid, -removedBytes, -removedCount);
      }

      res.json({ deletedCount: paths.length });
    } catch (err) {
      console.error('Bulk delete error:', err);
      res.status(500).json({ error: 'Failed to permanently delete selected files.' });
    }
  });

  // Stream multiple owned files as a single ZIP archive (preserving each file's true format & extension)
  app.post('/api/files/bulk-zip', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
      const uid = req.user!.uid;
      const rawItems = Array.isArray(req.body?.items) ? req.body.items : [];
      if (rawItems.length === 0) {
        res.status(400).json({ error: 'Select at least one document to archive.' });
        return;
      }
      if (rawItems.length > 100) {
        res.status(400).json({ error: 'Maximum 100 files per ZIP export.' });
        return;
      }

      const verifiedEntries: Array<{ absPath: string; entryName: string }> = [];
      const usedNames = new Set<string>();

      for (const item of rawItems) {
        const storagePath = String(item?.storagePath || '').trim();
        const displayName = String(item?.name || 'document').trim();
        const resolved = resolveConfinedPath(storagePath, uid);
        if (!resolved) {
          res.status(403).json({ error: 'Unauthorized file requested in archive.' });
          return;
        }
        try {
          await fsp.access(resolved.absPath, fs.constants.R_OK);
        } catch {
          continue;
        }

        const actual = await resolveAuthoritativeFileFormat(resolved.absPath, resolved.ext);
        let safeName = sanitizeDownloadFilename(displayName, actual.ext);
        let counter = 1;
        while (usedNames.has(safeName.toLowerCase())) {
          const base = safeName.slice(0, -(actual.ext.length + 1));
          safeName = `${base} (${counter}).${actual.ext}`;
          counter += 1;
        }
        usedNames.add(safeName.toLowerCase());
        verifiedEntries.push({ absPath: resolved.absPath, entryName: safeName });
      }

      if (verifiedEntries.length === 0) {
        res.status(404).json({ error: 'None of the selected files were found in storage.' });
        return;
      }

      const zipFilename = `RIKZEN-Documents-${new Date().toISOString().slice(0, 10)}.zip`;
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="${zipFilename}"`);
      res.setHeader('Cache-Control', 'private, no-store, no-cache, must-revalidate, max-age=0');

      const archive = createArchive('zip', { zlib: { level: 6 } });
      archive.on('error', (err: Error) => {
        console.error('Archive error:', err);
        if (!res.headersSent) {
          res.status(500).json({ error: 'Failed to create ZIP archive.' });
        } else {
          res.end();
        }
      });

      archive.pipe(res);
      for (const entry of verifiedEntries) {
        archive.file(entry.absPath, { name: entry.entryName });
      }
      await archive.finalize();
    } catch (err) {
      console.error('Bulk ZIP error:', err);
      if (!res.headersSent) {
        res.status(500).json({ error: 'Failed to generate ZIP archive.' });
      }
    }
  });

  // Wipe all private files for the authenticated user (used by Delete Account)
  app.delete('/api/files/account', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
      const uid = req.user!.uid;
      const userRoot = path.resolve(STORAGE_ROOT, uid);
      const userTmpRoot = path.resolve(TMP_UPLOAD_ROOT, uid);
      if (!userRoot.startsWith(STORAGE_ROOT + path.sep)) {
        res.status(403).json({ error: 'Invalid user directory.' });
        return;
      }
      await fsp.rm(userRoot, { recursive: true, force: true });
      if (userTmpRoot.startsWith(TMP_UPLOAD_ROOT + path.sep)) {
        await fsp.rm(userTmpRoot, { recursive: true, force: true });
      }
      userUsageCache.delete(uid);
      res.json({ purged: true });
    } catch (err) {
      console.error('Account purge error:', err);
      res.status(500).json({ error: 'Failed to purge user files.' });
    }
  });

  const httpServer = http.createServer(app);
  // Generous timeouts for large resumable uploads & large file downloads on slow mobile connections
  httpServer.keepAliveTimeout = 65_000;
  httpServer.headersTimeout = 70_000;
  httpServer.requestTimeout = 10 * 60 * 1000;

  // Mount Vite in development or serve built dist/ in production
  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir, { index: false }));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`RIKZEN DOCUMENT server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
