# RIKZEN DOCUMENT — Firestore Security Specification

## 1. Data Invariants

1. **Zero Cross-User Access (Strict Isolation)**: Every `profiles/{userId}`, `folders/{folderId}`, and `documents/{documentId}` document is strictly scoped to a single owner (`request.auth.uid`). No authenticated user may `get`, `list`, `create`, `update`, or `delete` another user's profile, folder, or document.
2. **Verified Identity**: All write operations require `request.auth != null && request.auth.token.email_verified == true`.
3. **Referential Integrity**: A `documents/{documentId}` record cannot be created or moved to a `folderId` unless `/folders/{folderId}` exists and is owned by `request.auth.uid`.
4. **Immutable Ownership & Creation Metadata**: `id`, `userId`, `createdAt`, `originalFilename`, `fileType`, `fileExtension`, and `fileSize` can never be mutated after creation. `storagePath` must remain confined to the owner's UID prefix.
5. **Temporal Integrity**: `createdAt` on create and `updatedAt` on create/update must strictly equal `request.time`. Soft-deletion sets `deletedAt == request.time`; restoration resets `deletedAt == null`.
6. **Strict Schema & Bounds**: Unknown shadow fields are rejected via `hasOnly` on create and `affectedKeys().hasOnly(...)` on every update action. All string fields enforce explicit `.size()` bounds matching `firebase-blueprint.json`.

## 2. The "Dirty Dozen" Adversarial Payloads (Must All Return `PERMISSION_DENIED`)

1. **Unauthenticated Read**: Read `/profiles/userA` with `auth == null`.
2. **Cross-User Profile PII Read**: Authenticated as `userB`, `get` `/profiles/userA`.
3. **Blanket List Scraping**: Authenticated as `userB`, `list` `/folders` or `/documents` without filtering to `userId == 'userB'`.
4. **Unverified Email Write**: Authenticated as `userA` with `email_verified: false`, attempt to `create` `/folders/f1`.
5. **Identity Spoofing on Folder Create**: Authenticated as `userA`, `create` `/folders/f1` with `userId: "userB"`.
6. **Shadow Field Injection (Ghost Field)**: Authenticated as `userA`, `create` `/profiles/userA` with extra field `isAdmin: true`.
7. **Orphaned Document Create (Foreign/Nonexistent Folder)**: Authenticated as `userA`, `create` `/documents/d1` referencing `folderId: "folder_owned_by_userB"`.
8. **ID Poisoning Attack**: Authenticated as `userA`, `create` `/folders/../../etc/passwd` or a 200-char document ID.
9. **Value Poisoning on Update**: Authenticated as `userA`, `update` `/documents/d1` setting `name` to a 500-character string or a boolean `true`.
10. **Immutable Field Tampering**: Authenticated as `userA`, `update` `/documents/d1` trying to alter `userId`, `fileSize`, or `createdAt`.
11. **Timestamp Forgery**: Authenticated as `userA`, `create` `/folders/f2` with backdated client `createdAt` instead of `request.time`.
12. **Storage Path Escape**: Authenticated as `userA`, `create` `/documents/d2` with `storagePath: "userB/folder1/secret.pdf"` or `"../escape.pdf"`.
