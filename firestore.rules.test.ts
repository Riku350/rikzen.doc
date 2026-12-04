/**
 * RIKZEN DOCUMENT — Firestore Security Rules Test Suite (Dirty Dozen Verification)
 * Run against Firebase Emulator Suite with @firebase/rules-unit-testing.
 */
import { readFileSync } from 'node:fs';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';

let testEnv: RulesTestEnvironment;

export async function runDirtyDozenSecurityTests() {
  testEnv = await initializeTestEnvironment({
    projectId: 'rikzen-document-security-test',
    firestore: {
      rules: readFileSync('firestore.rules', 'utf8'),
    },
  });

  const userA = testEnv.authenticatedContext('userA', {
    email: 'alice@gmail.com',
    email_verified: true,
  });
  const userB = testEnv.authenticatedContext('userB', {
    email: 'bob@gmail.com',
    email_verified: true,
  });
  const unverifiedA = testEnv.authenticatedContext('userA', {
    email: 'alice@gmail.com',
    email_verified: false,
  });
  const anon = testEnv.unauthenticatedContext();

  // Seed valid User A profile and folder
  await assertSucceeds(
    setDoc(doc(userA.firestore(), 'profiles', 'userA'), {
      id: 'userA',
      fullName: 'Alice Sharma',
      email: 'alice@gmail.com',
      avatarUrl: '',
      storageUsedBytes: 0,
      storageQuotaBytes: 536870912000,
      theme: 'light',
      initializedDefaults: true,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
  );

  await assertSucceeds(
    setDoc(doc(userA.firestore(), 'folders', 'folder_aadhaar'), {
      id: 'folder_aadhaar',
      userId: 'userA',
      name: 'Aadhaar Card',
      icon: 'id-card',
      isDefault: true,
      sortOrder: 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
  );

  // 1. Unauthenticated Read
  await assertFails(getDoc(doc(anon.firestore(), 'profiles', 'userA')));

  // 2. Cross-User Profile PII Read
  await assertFails(getDoc(doc(userB.firestore(), 'profiles', 'userA')));

  // 3. Blanket List Scraping without userId filter
  await assertFails(getDocs(collection(userB.firestore(), 'folders')));

  // 4. Unverified Email Write
  await assertFails(
    setDoc(doc(unverifiedA.firestore(), 'folders', 'folder_unverified'), {
      id: 'folder_unverified',
      userId: 'userA',
      name: 'Unverified Folder',
      icon: 'folder',
      isDefault: false,
      sortOrder: 14,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
  );

  // 5. Identity Spoofing on Folder Create
  await assertFails(
    setDoc(doc(userA.firestore(), 'folders', 'folder_spoof'), {
      id: 'folder_spoof',
      userId: 'userB',
      name: 'Spoofed',
      icon: 'folder',
      isDefault: false,
      sortOrder: 15,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
  );

  // 6. Shadow Field Injection (Ghost Field)
  await assertFails(
    setDoc(doc(userB.firestore(), 'profiles', 'userB'), {
      id: 'userB',
      fullName: 'Bob',
      email: 'bob@gmail.com',
      avatarUrl: '',
      storageUsedBytes: 0,
      storageQuotaBytes: 536870912000,
      theme: 'light',
      initializedDefaults: false,
      isAdmin: true,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
  );

  // 7. Orphaned Document Create (Foreign Folder)
  await assertFails(
    setDoc(doc(userB.firestore(), 'documents', 'doc_orphan'), {
      id: 'doc_orphan',
      userId: 'userB',
      folderId: 'folder_aadhaar',
      name: 'Stolen Folder Ref',
      originalFilename: 'test.pdf',
      storagePath: 'userB/folder_aadhaar/doc_orphan.pdf',
      fileType: 'application/pdf',
      fileExtension: 'pdf',
      fileSize: 1024,
      description: '',
      isFavorite: false,
      deletedAt: null,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
  );

  // 8. ID Poisoning Attack (over 128 chars)
  await assertFails(
    setDoc(doc(userA.firestore(), 'folders', 'a'.repeat(150)), {
      id: 'a'.repeat(150),
      userId: 'userA',
      name: 'Long ID',
      icon: 'folder',
      isDefault: false,
      sortOrder: 16,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
  );

  // Seed valid document for User A
  await assertSucceeds(
    setDoc(doc(userA.firestore(), 'documents', 'doc_valid_1'), {
      id: 'doc_valid_1',
      userId: 'userA',
      folderId: 'folder_aadhaar',
      name: 'My Aadhaar Card',
      originalFilename: 'aadhaar.pdf',
      storagePath: 'userA/folder_aadhaar/doc_valid_1.pdf',
      fileType: 'application/pdf',
      fileExtension: 'pdf',
      fileSize: 204800,
      description: 'Masked Aadhaar copy',
      isFavorite: false,
      deletedAt: null,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
  );

  // 9. Value Poisoning on Update (oversized name)
  await assertFails(
    updateDoc(doc(userA.firestore(), 'documents', 'doc_valid_1'), {
      name: 'X'.repeat(300),
      updatedAt: serverTimestamp(),
    })
  );

  // 10. Immutable Field Tampering
  await assertFails(
    updateDoc(doc(userA.firestore(), 'documents', 'doc_valid_1'), {
      fileSize: 1,
      updatedAt: serverTimestamp(),
    })
  );

  // 11. Timestamp Forgery
  await assertFails(
    setDoc(doc(userA.firestore(), 'folders', 'folder_time_forge'), {
      id: 'folder_time_forge',
      userId: 'userA',
      name: 'Forged Time',
      icon: 'folder',
      isDefault: false,
      sortOrder: 17,
      createdAt: new Date('2020-01-01T00:00:00Z'),
      updatedAt: new Date('2020-01-01T00:00:00Z'),
    })
  );

  // 12. Storage Path Escape
  await assertFails(
    setDoc(doc(userA.firestore(), 'documents', 'doc_escape'), {
      id: 'doc_escape',
      userId: 'userA',
      folderId: 'folder_aadhaar',
      name: 'Escape Attempt',
      originalFilename: 'escape.pdf',
      storagePath: 'userB/folder_aadhaar/doc_escape.pdf',
      fileType: 'application/pdf',
      fileExtension: 'pdf',
      fileSize: 1024,
      description: '',
      isFavorite: false,
      deletedAt: null,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
  );

  // Valid scoped list query succeeds
  await assertSucceeds(
    getDocs(
      query(collection(userA.firestore(), 'documents'), where('userId', '==', 'userA'))
    )
  );

  await testEnv.cleanup();
}
