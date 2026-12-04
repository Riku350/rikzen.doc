import type { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import {
  bulkDeleteStoredFiles,
  deleteStoredFile,
  inspectStoredDocuments,
  moveStoredFile,
  purgeAccountStorage,
  uploadFileSmart,
} from './api.ts';
import {
  clearBinaryCache,
  deleteDocumentCloudChunks,
  MAX_CLOUD_PERSISTED_FILE_BYTES,
  persistFileToCloudChunks,
  putBinaryInCache,
} from './cloudFileStore.ts';
import { db, handleFirestoreError, OperationType } from './firebase.ts';
import {
  ALLOWED_EXTENSIONS,
  buildPreservedDownloadFilename,
  DEFAULT_CATEGORIES,
  EXTENSION_TO_MIME,
  generateSafeId,
  getFileExtension,
  resolveDocumentExtension,
  STORAGE_QUOTA_BYTES,
  VALIDATION_LIMITS,
  type AllowedExtension,
  type FolderIconKey,
  type ThemePreference,
  type UserProfile,
  type VaultDocument,
  type VaultFolder,
} from '../types/vault.ts';

function sanitizeString(value: string, maxLength: number): string {
  return value.trim().slice(0, maxLength);
}

export async function ensureProfileAndDefaultFolders(user: User): Promise<void> {
  const uid = user.uid;
  const profilePath = `profiles/${uid}`;
  const profileRef = doc(db, 'profiles', uid);

  let existingProfile: UserProfile | null = null;
  try {
    const snap = await getDoc(profileRef);
    if (snap.exists()) {
      existingProfile = snap.data() as UserProfile;
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, profilePath);
  }

  const displayName = sanitizeString(
    user.displayName || user.email?.split('@')[0] || 'Vault Member',
    VALIDATION_LIMITS.fullNameMax
  );
  const avatarUrl = sanitizeString(user.photoURL || '', VALIDATION_LIMITS.avatarUrlMax);
  const email = sanitizeString(user.email || '', 254);

  if (!existingProfile) {
    try {
      await setDoc(profileRef, {
        id: uid,
        fullName: displayName,
        email,
        avatarUrl,
        storageUsedBytes: 0,
        storageQuotaBytes: STORAGE_QUOTA_BYTES,
        theme: 'light' as ThemePreference,
        initializedDefaults: false,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, profilePath);
    }
  } else {
    if (existingProfile.fullName !== displayName || existingProfile.avatarUrl !== avatarUrl) {
      try {
        await updateDoc(profileRef, {
          fullName: displayName,
          avatarUrl,
          updatedAt: serverTimestamp(),
        });
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, profilePath);
      }
    }
    if (existingProfile.storageQuotaBytes !== STORAGE_QUOTA_BYTES) {
      try {
        await updateDoc(profileRef, {
          storageQuotaBytes: STORAGE_QUOTA_BYTES,
          updatedAt: serverTimestamp(),
        });
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, profilePath);
      }
    }
  }

  // Create the 13 default document folders idempotently if not yet initialized
  if (!existingProfile?.initializedDefaults) {
    const foldersQuery = query(collection(db, 'folders'), where('userId', '==', uid));
    let existingFolderIds = new Set<string>();
    try {
      const snap = await getDocs(foldersQuery);
      existingFolderIds = new Set(snap.docs.map((d) => d.id));
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, 'folders');
    }

    const batch = writeBatch(db);
    let hasWrites = false;

    DEFAULT_CATEGORIES.forEach((cat, index) => {
      const folderId = `${uid}_${cat.slug}`.slice(0, VALIDATION_LIMITS.idMax);
      if (!existingFolderIds.has(folderId)) {
        const folderRef = doc(db, 'folders', folderId);
        batch.set(folderRef, {
          id: folderId,
          userId: uid,
          name: cat.name,
          icon: cat.icon,
          isDefault: true,
          sortOrder: index,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        hasWrites = true;
      }
    });

    batch.update(profileRef, {
      initializedDefaults: true,
      updatedAt: serverTimestamp(),
    });
    hasWrites = true;

    if (hasWrites) {
      try {
        await batch.commit();
      } catch (error) {
        handleFirestoreError(error, OperationType.WRITE, 'folders');
      }
    }
  }
}

export function subscribeProfile(
  uid: string,
  onData: (profile: UserProfile | null) => void
): Unsubscribe {
  const path = `profiles/${uid}`;
  return onSnapshot(
    doc(db, 'profiles', uid),
    (snap) => {
      onData(snap.exists() ? (snap.data() as UserProfile) : null);
    },
    (error) => {
      handleFirestoreError(error, OperationType.GET, path);
    }
  );
}

export function subscribeFolders(
  uid: string,
  onData: (folders: VaultFolder[]) => void
): Unsubscribe {
  const q = query(collection(db, 'folders'), where('userId', '==', uid));
  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs
        .map((d) => d.data() as VaultFolder)
        .sort((a, b) => (a.sortOrder ?? 999) - (b.sortOrder ?? 999) || a.name.localeCompare(b.name));
      onData(list);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, 'folders');
    }
  );
}

export function subscribeDocuments(
  uid: string,
  onData: (documents: VaultDocument[]) => void
): Unsubscribe {
  const q = query(collection(db, 'documents'), where('userId', '==', uid));
  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs
        .map((d) => d.data() as VaultDocument)
        .sort((a, b) => {
          const timeA = a.createdAt?.toMillis() ?? Date.now();
          const timeB = b.createdAt?.toMillis() ?? Date.now();
          return timeB - timeA;
        });
      onData(list);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, 'documents');
    }
  );
}

export async function createCustomFolder(params: {
  uid: string;
  name: string;
  icon: FolderIconKey;
  sortOrder: number;
}): Promise<VaultFolder> {
  const cleanName = sanitizeString(params.name, VALIDATION_LIMITS.folderNameMax);
  if (!cleanName) throw new Error('Folder name cannot be empty.');

  const folderId = generateSafeId('fld');
  const folderRef = doc(db, 'folders', folderId);
  const payload = {
    id: folderId,
    userId: params.uid,
    name: cleanName,
    icon: params.icon,
    isDefault: false,
    sortOrder: Math.max(0, Math.min(10000, params.sortOrder)),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(folderRef, payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `folders/${folderId}`);
  }

  return {
    ...payload,
    createdAt: null,
    updatedAt: null,
  };
}

export async function updateFolderDetails(params: {
  folderId: string;
  name: string;
  icon: FolderIconKey;
}): Promise<void> {
  const cleanName = sanitizeString(params.name, VALIDATION_LIMITS.folderNameMax);
  if (!cleanName) throw new Error('Folder name cannot be empty.');

  const path = `folders/${params.folderId}`;
  try {
    await updateDoc(doc(db, 'folders', params.folderId), {
      name: cleanName,
      icon: params.icon,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteFolderSafely(params: {
  folder: VaultFolder;
  documentsInFolder: VaultDocument[];
  destinationFolderId?: string;
  actionForDocuments: 'move' | 'trash';
}): Promise<void> {
  const { folder, documentsInFolder, destinationFolderId, actionForDocuments } = params;

  if (documentsInFolder.length > 0) {
    if (actionForDocuments === 'move') {
      if (!destinationFolderId) {
        throw new Error('Choose a destination folder to keep your documents safe.');
      }
      await moveDocumentsToFolder(documentsInFolder, destinationFolderId);
    } else {
      // Soft-delete active docs first so nothing is permanently lost accidentally
      const activeDocs = documentsInFolder.filter((d) => !d.deletedAt);
      if (activeDocs.length > 0) {
        await softDeleteDocuments(activeDocs);
      }
    }
  }

  const path = `folders/${folder.id}`;
  try {
    await deleteDoc(doc(db, 'folders', folder.id));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function createDocumentRecord(params: {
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
}): Promise<void> {
  const path = `documents/${params.id}`;
  const cleanName = sanitizeString(params.name, VALIDATION_LIMITS.docNameMax) || 'Untitled Document';
  const cleanFilename = sanitizeString(params.originalFilename, VALIDATION_LIMITS.filenameMax);
  const cleanDescription = sanitizeString(params.description, VALIDATION_LIMITS.descriptionMax);

  try {
    await setDoc(doc(db, 'documents', params.id), {
      id: params.id,
      userId: params.userId,
      folderId: params.folderId,
      name: cleanName,
      originalFilename: cleanFilename,
      storagePath: params.storagePath,
      fileType: params.fileType,
      fileExtension: params.fileExtension,
      fileSize: params.fileSize,
      description: cleanDescription,
      isFavorite: false,
      deletedAt: null,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateDocumentMeta(params: {
  documentId: string;
  name: string;
  description: string;
}): Promise<void> {
  const cleanName = sanitizeString(params.name, VALIDATION_LIMITS.docNameMax);
  if (!cleanName) throw new Error('Document name cannot be empty.');
  const cleanDescription = sanitizeString(params.description, VALIDATION_LIMITS.descriptionMax);

  const path = `documents/${params.documentId}`;
  try {
    await updateDoc(doc(db, 'documents', params.documentId), {
      name: cleanName,
      description: cleanDescription,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function toggleDocumentFavorite(documentId: string, isFavorite: boolean): Promise<void> {
  const path = `documents/${documentId}`;
  try {
    await updateDoc(doc(db, 'documents', documentId), {
      isFavorite,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function moveDocumentsToFolder(
  documents: VaultDocument[],
  targetFolderId: string
): Promise<void> {
  for (const item of documents) {
    if (item.folderId === targetFolderId) continue;
    const trueExt = resolveDocumentExtension(item);
    let nextStoragePath = `${item.userId}/${targetFolderId}/${item.id}.${trueExt}`;
    try {
      const moved = await moveStoredFile({
        fromPath: item.storagePath,
        toFolderId: targetFolderId,
      });
      nextStoragePath = moved.storagePath;
    } catch {
      // File lives durably in Cloud Firestore chunks even if ephemeral server cache reset
    }
    const path = `documents/${item.id}`;
    try {
      await updateDoc(doc(db, 'documents', item.id), {
        folderId: targetFolderId,
        storagePath: nextStoragePath,
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, path);
    }
  }
}

export async function softDeleteDocuments(documents: VaultDocument[]): Promise<void> {
  const batch = writeBatch(db);
  for (const item of documents) {
    batch.update(doc(db, 'documents', item.id), {
      deletedAt: serverTimestamp(),
      isFavorite: false,
      updatedAt: serverTimestamp(),
    });
  }
  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, 'documents');
  }
}

export async function restoreDocumentFromBin(params: {
  document: VaultDocument;
  existingFolderIds: Set<string>;
  fallbackFolderId: string;
}): Promise<void> {
  const { document: item, existingFolderIds, fallbackFolderId } = params;
  const path = `documents/${item.id}`;

  if (existingFolderIds.has(item.folderId)) {
    try {
      await updateDoc(doc(db, 'documents', item.id), {
        deletedAt: null,
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, path);
    }
    return;
  }

  // Original folder was deleted; move stored file to fallback folder before restoring
  const trueExt = resolveDocumentExtension(item);
  let nextStoragePath = `${item.userId}/${fallbackFolderId}/${item.id}.${trueExt}`;
  try {
    const moved = await moveStoredFile({
      fromPath: item.storagePath,
      toFolderId: fallbackFolderId,
    });
    nextStoragePath = moved.storagePath;
  } catch {
    // Cloud Firestore chunks remain attached to item.id even if ephemeral server cache reset
  }

  try {
    await updateDoc(doc(db, 'documents', item.id), {
      deletedAt: null,
      folderId: fallbackFolderId,
      storagePath: nextStoragePath,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function permanentlyDeleteDocuments(documents: VaultDocument[]): Promise<void> {
  if (documents.length === 0) return;

  // Clean up ephemeral server cache (best-effort) and permanent Cloud Firestore chunks
  try {
    if (documents.length === 1) {
      await deleteStoredFile(documents[0].storagePath);
    } else {
      await bulkDeleteStoredFiles(documents.map((d) => d.storagePath));
    }
  } catch {
    // Continue cleaning up cloud chunks and metadata even if server cache already cleared
  }

  await Promise.all(
    documents.map((item) => deleteDocumentCloudChunks(item.id, item.userId))
  );

  const batch = writeBatch(db);
  for (const item of documents) {
    batch.delete(doc(db, 'documents', item.id));
  }
  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, 'documents');
  }
}

export async function updateProfileTheme(uid: string, theme: ThemePreference): Promise<void> {
  const path = `profiles/${uid}`;
  try {
    await updateDoc(doc(db, 'profiles', uid), {
      theme,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function syncProfileStorageUsed(uid: string, totalBytes: number): Promise<void> {
  const clamped = Math.max(0, Math.min(STORAGE_QUOTA_BYTES, Math.round(totalBytes)));
  const path = `profiles/${uid}`;
  try {
    await updateDoc(doc(db, 'profiles', uid), {
      storageUsedBytes: clamped,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteEntireUserAccount(
  uid: string,
  allDocuments: VaultDocument[],
  allFolders: VaultFolder[]
): Promise<void> {
  // 1. Wipe all binary files in private server storage & durable cloud chunks
  try {
    await purgeAccountStorage();
  } catch {
    // Non-fatal
  }
  await Promise.all(allDocuments.map((d) => deleteDocumentCloudChunks(d.id, uid)));
  clearBinaryCache();

  // 2. Delete Firestore documents, folders, and profile in chunks (<= 450 writes per batch)
  const refs = [
    ...allDocuments.map((d) => doc(db, 'documents', d.id)),
    ...allFolders.map((f) => doc(db, 'folders', f.id)),
    doc(db, 'profiles', uid),
  ];

  for (let i = 0; i < refs.length; i += 400) {
    const chunk = refs.slice(i, i + 400);
    const batch = writeBatch(db);
    for (const ref of chunk) {
      batch.delete(ref);
    }
    try {
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `profiles/${uid}`);
    }
  }
}

/**
 * Restores an older document whose ephemeral server file was lost before permanent cloud storage
 * was enabled: uploads the replacement file durably to Cloud Firestore + server cache, preserves
 * the original title, folder, notes, and favorite status, and deletes the broken legacy record.
 */
export async function replaceMissingDocumentFile(params: {
  oldDoc: VaultDocument;
  file: File;
  onProgress?: (percent: number) => void;
}): Promise<string> {
  const { oldDoc, file, onProgress } = params;
  const ext = getFileExtension(file.name);
  if (!ALLOWED_EXTENSIONS.includes(ext as AllowedExtension)) {
    throw new Error(
      'Unsupported format. Please select PDF, JPG, JPEG, PNG, WEBP, DOC, DOCX, MP4, WEBM, or MOV.'
    );
  }
  if (file.size <= 0) {
    throw new Error('Selected file is empty.');
  }

  const newDocId = generateSafeId('doc');
  const typedExt = ext as AllowedExtension;
  const canonicalMime = EXTENSION_TO_MIME[typedExt];
  const storagePath = `${oldDoc.userId}/${oldDoc.folderId}/${newDocId}.${typedExt}`;

  onProgress?.(10);

  // 1. Persist binary durably in Cloud Firestore chunks (up to 50 MB)
  if (file.size <= MAX_CLOUD_PERSISTED_FILE_BYTES) {
    await persistFileToCloudChunks({
      documentId: newDocId,
      userId: oldDoc.userId,
      file,
      onProgress: (snap) => onProgress?.(Math.min(75, Math.max(10, Math.round(snap.percent * 0.75)))),
    });
  }

  // 2. Also upload to Express server (required for > 50 MB, best-effort fast cache for <= 50 MB)
  try {
    await uploadFileSmart({
      file,
      folderId: oldDoc.folderId,
      documentId: newDocId,
      onProgress: (snap) => {
        if (file.size > MAX_CLOUD_PERSISTED_FILE_BYTES) {
          onProgress?.(Math.min(90, snap.percent));
        }
      },
    });
  } catch (err) {
    if (file.size > MAX_CLOUD_PERSISTED_FILE_BYTES) {
      throw err;
    }
  }

  onProgress?.(90);

  // 3. Create new document record preserving name, folder, and description
  await createDocumentRecord({
    id: newDocId,
    userId: oldDoc.userId,
    folderId: oldDoc.folderId,
    name: oldDoc.name,
    originalFilename: sanitizeString(
      buildPreservedDownloadFilename(file.name, file.name, typedExt),
      VALIDATION_LIMITS.filenameMax
    ),
    storagePath,
    fileType: canonicalMime,
    fileExtension: typedExt,
    fileSize: file.size,
    description: oldDoc.description || '',
  });

  if (oldDoc.isFavorite) {
    await toggleDocumentFavorite(newDocId, true).catch(() => {});
  }

  putBinaryInCache(newDocId, storagePath, file, canonicalMime, typedExt);

  // 4. Clean up broken legacy record
  await permanentlyDeleteDocuments([oldDoc]).catch(() => {});

  onProgress?.(100);
  return newDocId;
}

/**
 * Safely inspects existing Firestore document records against actual stored files on the server.
 * Repairs only mismatched metadata (fileType, fileExtension, originalFilename) without modifying
 * or touching any actual stored files.
 */
export async function repairMismatchedDocumentMetadata(
  documents: VaultDocument[]
): Promise<number> {
  if (documents.length === 0) return 0;

  let repairedCount = 0;
  for (let i = 0; i < documents.length; i += 100) {
    const slice = documents.slice(i, i + 100);
    const inspected = await inspectStoredDocuments(slice.map((d) => d.storagePath));

    for (const docItem of slice) {
      const pathExt = getFileExtension(docItem.storagePath);
      if (!ALLOWED_EXTENSIONS.includes(pathExt as AllowedExtension)) continue;

      const actual = inspected[docItem.storagePath];
      // storagePath extension must stay aligned with Firestore rule storagePath == uid/folderId/id.ext
      const canonicalExt = pathExt as AllowedExtension;
      const canonicalMime =
        actual?.exists && actual.fileExtension === canonicalExt
          ? actual.fileType
          : EXTENSION_TO_MIME[canonicalExt];
      const repairedOriginalFilename = sanitizeString(
        buildPreservedDownloadFilename(docItem.originalFilename, docItem.name, canonicalExt),
        VALIDATION_LIMITS.filenameMax
      );

      const needsRepair =
        docItem.fileExtension !== canonicalExt ||
        docItem.fileType !== canonicalMime ||
        docItem.originalFilename !== repairedOriginalFilename;

      if (!needsRepair) continue;

      try {
        await updateDoc(doc(db, 'documents', docItem.id), {
          fileExtension: canonicalExt,
          fileType: canonicalMime,
          originalFilename: repairedOriginalFilename,
          updatedAt: serverTimestamp(),
        });
        repairedCount += 1;
      } catch {
        // Non-fatal: never interrupt vault usage if a single metadata repair fails
      }
    }
  }

  return repairedCount;
}
