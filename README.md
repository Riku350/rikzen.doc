# RIKZEN DOCUMENT

> **Your Documents. Your Privacy. Always Accessible.**

RIKZEN DOCUMENT is a full-stack personal document vault web application designed for securely storing, organizing, previewing, downloading, and managing personal identification, academic, banking, medical, and property documents from desktop and mobile devices.

## Features

- **Google Sign-In & Persistent Sessions**: One-click Google authentication with automatic profile initialization and 13 default document folders (`Aadhaar Card`, `PAN Card`, `Voter ID`, `Driving Licence`, `Passport`, `Education Documents`, `Marksheet`, `Certificates`, `Bank Documents`, `Personal Documents`, `Property Documents`, `Medical Documents`, `Other Documents`) plus custom folder creation.
- **Private Document Storage**: Files are stored outside public directories in per-user paths (`userId/folderId/documentId.ext`), validated by MIME type, file extension, magic bytes, and size (25 MB max), and streamed strictly via authenticated endpoints or time-expiring HMAC-SHA256 signed URLs.
- **Full Document Management**: Drag-and-drop single or multi-file upload with live progress, cancel/retry support, in-app PDF viewer, zoomable full-screen image preview, rename, description editing, favorites, move between folders, temporary secure sharing links, soft-delete Recycle Bin with restore/permanent delete, and bulk ZIP export.
- **PWA Installable**: Includes Web App Manifest, PNG icons (`180x180`, `192x192`, `512x512`, maskable `512x512`), in-app install prompt, offline status indicator, and a strict `NetworkOnly` service worker policy on `/api/*` so private document contents are never cached.

## Running Locally

```bash
npm install
npm run dev
```

The Express + Vite full-stack server runs on `http://localhost:3000`.

## Environment Variables

See `.env.example`:

- `RIKZEN_SIGNING_SECRET` — Server-side secret used to HMAC-sign temporary preview and share links (never expose in frontend code).
- `APP_URL` — Public base URL of the deployed app.

## Security Architecture

- **Firestore Security Rules (`firestore.rules`)**: Strict per-user isolation on `/profiles/{userId}`, `/folders/{folderId}`, and `/documents/{documentId}`, requiring verified Google email (`request.auth.token.email_verified == true`), strict field schemas, server timestamps, and parent folder ownership verification.
- **Private Storage API (`server.ts`)**: Verifies Firebase ID tokens on every mutating or file-signing request, checks path confinement against traversal, validates file magic bytes, and serves files with `Cache-Control: private, no-store`.

## Deployment

### Netlify (Frontend SPA)

`netlify.toml` is pre-configured with:
- **Build command**: `npm run build`
- **Publish directory**: `dist`
- **SPA Redirects**: `/* -> /index.html (200)`

### Optional Supabase Migration Reference

If migrating the metadata and storage layer to Supabase PostgreSQL, apply `supabase/migrations/001_initial_schema.sql` in the Supabase SQL Editor and configure Google OAuth callback URLs (`https://<your-domain>/auth/v1/callback`) in Google Cloud Console and Supabase Auth settings.
