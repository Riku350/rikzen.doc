import type { Timestamp } from 'firebase/firestore';

export type ThemePreference = 'light' | 'dark' | 'system';

export type AllowedExtension =
  | 'pdf'
  | 'jpg'
  | 'jpeg'
  | 'png'
  | 'webp'
  | 'doc'
  | 'docx'
  | 'mp4'
  | 'webm'
  | 'mov';

export type FolderIconKey =
  | 'id-card'
  | 'credit-card'
  | 'vote'
  | 'car'
  | 'globe'
  | 'graduation-cap'
  | 'file-spreadsheet'
  | 'award'
  | 'landmark'
  | 'user-check'
  | 'home'
  | 'heart-pulse'
  | 'folder'
  | 'briefcase'
  | 'shield'
  | 'file-text';

export interface UserProfile {
  id: string;
  fullName: string;
  email: string;
  avatarUrl: string;
  storageUsedBytes: number;
  storageQuotaBytes: number;
  theme: ThemePreference;
  initializedDefaults: boolean;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface VaultFolder {
  id: string;
  userId: string;
  name: string;
  icon: FolderIconKey;
  isDefault: boolean;
  sortOrder: number;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface VaultDocument {
  id: string;
  userId: string;
  folderId: string;
  name: string;
  originalFilename: string;
  storagePath: string;
  fileType: string;
  fileExtension: AllowedExtension;
  fileSize: number;
  description: string;
  isFavorite: boolean;
  deletedAt: Timestamp | null;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface StorageSummary {
  usedBytes: number;
  targetQuotaBytes: number;
  effectiveQuotaBytes: number;
  remainingBytes: number;
  capacityLimited: boolean;
  fileCount: number;
}

export type AppSection =
  | 'dashboard'
  | 'documents'
  | 'folders'
  | 'favorites'
  | 'recycle-bin'
  | 'settings';

export const STORAGE_QUOTA_BYTES = 536_870_912_000; // 500 GB per user
export const MAX_FILE_SIZE_BYTES = 524_288_000; // 500 MB per file (via resumable chunked upload)

// Verbatim constraints synchronized with firebase-blueprint.json and firestore.rules
export const VALIDATION_LIMITS = {
  idMax: 128,
  idPattern: /^[a-zA-Z0-9_-]+$/,
  folderNameMax: 100,
  docNameMax: 200,
  filenameMax: 255,
  descriptionMax: 1000,
  fullNameMax: 120,
  avatarUrlMax: 2048,
} as const;

export const ALLOWED_EXTENSIONS: AllowedExtension[] = [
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
];

export const EXTENSION_TO_MIME: Record<AllowedExtension, string> = {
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

export const ACCEPT_FILE_INPUT =
  '.pdf,.jpg,.jpeg,.png,.webp,.doc,.docx,.mp4,.webm,.mov,application/pdf,image/jpeg,image/png,image/webp,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,video/mp4,video/webm,video/quicktime';

export const DEFAULT_CATEGORIES: ReadonlyArray<{
  slug: string;
  name: string;
  icon: FolderIconKey;
}> = [
  { slug: 'aadhaar-card', name: 'Aadhaar Card', icon: 'id-card' },
  { slug: 'pan-card', name: 'PAN Card', icon: 'credit-card' },
  { slug: 'voter-id', name: 'Voter ID', icon: 'vote' },
  { slug: 'driving-licence', name: 'Driving Licence', icon: 'car' },
  { slug: 'passport', name: 'Passport', icon: 'globe' },
  { slug: 'education-documents', name: 'Education Documents', icon: 'graduation-cap' },
  { slug: 'marksheet', name: 'Marksheet', icon: 'file-spreadsheet' },
  { slug: 'certificates', name: 'Certificates', icon: 'award' },
  { slug: 'bank-documents', name: 'Bank Documents', icon: 'landmark' },
  { slug: 'personal-documents', name: 'Personal Documents', icon: 'user-check' },
  { slug: 'property-documents', name: 'Property Documents', icon: 'home' },
  { slug: 'medical-documents', name: 'Medical Documents', icon: 'heart-pulse' },
  { slug: 'other-documents', name: 'Other Documents', icon: 'folder' },
];

export const FOLDER_ICON_OPTIONS: ReadonlyArray<{ key: FolderIconKey; label: string }> = [
  { key: 'id-card', label: 'Identity' },
  { key: 'credit-card', label: 'Card' },
  { key: 'vote', label: 'Voter' },
  { key: 'car', label: 'Vehicle' },
  { key: 'globe', label: 'Passport' },
  { key: 'graduation-cap', label: 'Education' },
  { key: 'file-spreadsheet', label: 'Marksheet' },
  { key: 'award', label: 'Certificate' },
  { key: 'landmark', label: 'Banking' },
  { key: 'user-check', label: 'Personal' },
  { key: 'home', label: 'Property' },
  { key: 'heart-pulse', label: 'Medical' },
  { key: 'folder', label: 'Folder' },
  { key: 'briefcase', label: 'Work' },
  { key: 'shield', label: 'Insurance' },
  { key: 'file-text', label: 'Records' },
];

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const val = bytes / Math.pow(1024, i);
  if (i === 0) return `${Math.round(val)} B`;
  const rounded = val >= 100 ? Math.round(val) : Number(val.toFixed(1));
  return `${rounded} ${units[i]}`;
}

export function formatTimestamp(ts: Timestamp | null | undefined): string {
  if (!ts) return 'Just now';
  try {
    const date = ts.toDate();
    return new Intl.DateTimeFormat('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    }).format(date);
  } catch {
    return 'Recent';
  }
}

export function formatSpeed(bytesPerSecond: number): string {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return '';
  return `${formatBytes(bytesPerSecond)}/s`;
}

export function isImageExtension(ext: string): boolean {
  return ['jpg', 'jpeg', 'png', 'webp'].includes(ext.toLowerCase());
}

export function isPdfExtension(ext: string): boolean {
  return ext.toLowerCase() === 'pdf';
}

export function isWordExtension(ext: string): boolean {
  return ['doc', 'docx'].includes(ext.toLowerCase());
}

export function isVideoExtension(ext: string): boolean {
  return ['mp4', 'webm', 'mov'].includes(ext.toLowerCase());
}

export function getFileExtension(filename: string): string {
  const parts = filename.split('.');
  if (parts.length < 2) return '';
  return parts[parts.length - 1].toLowerCase().trim();
}

export function stripExtension(filename: string): string {
  const idx = filename.lastIndexOf('.');
  if (idx <= 0) return filename;
  return filename.slice(0, idx);
}

/**
 * Extracts the true file extension from a document's storagePath (falling back to fileExtension).
 * Never guesses format from the user-editable display name.
 */
export function resolveDocumentExtension(
  docItem: Pick<VaultDocument, 'storagePath' | 'fileExtension'>
): AllowedExtension {
  const fromPath = getFileExtension(docItem.storagePath || '');
  if (ALLOWED_EXTENSIONS.includes(fromPath as AllowedExtension)) {
    return fromPath as AllowedExtension;
  }
  const fallback = (docItem.fileExtension || '').toLowerCase();
  if (ALLOWED_EXTENSIONS.includes(fallback as AllowedExtension)) {
    return fallback as AllowedExtension;
  }
  return 'pdf';
}

/**
 * Builds a clean download filename that ALWAYS preserves the true original extension
 * and strips any conflicting extension typed into the document title (e.g. "Aadhaar.pdf" on a JPG -> "Aadhaar.jpg").
 */
export function buildPreservedDownloadFilename(
  preferredName: string,
  originalFilename: string,
  trueExtension: string
): string {
  const ext = trueExtension.toLowerCase().replace(/^\./, '');
  let base = (preferredName || stripExtension(originalFilename) || 'document')
    .replace(/[\r\n"/\\<>:*?|]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180);

  // Strip trailing known extension if the user typed one (especially conflicting ones like .pdf on a .jpg)
  const trailingExt = getFileExtension(base);
  if (trailingExt && ALLOWED_EXTENSIONS.includes(trailingExt as AllowedExtension)) {
    base = stripExtension(base).trim();
  }

  return `${base || 'document'}.${ext}`;
}

export function generateSafeId(prefix: string): string {
  const random =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '')
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
  return `${prefix}_${random}`.slice(0, VALIDATION_LIMITS.idMax);
}
