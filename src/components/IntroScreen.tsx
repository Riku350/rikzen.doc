import React, { useState } from 'react';
import {
  ArrowRight,
  FolderLock,
  Lock,
  Moon,
  ShieldCheck,
  Smartphone,
  Sun,
} from 'lucide-react';
import { PWAInstallButton } from './PWAInstallButton.tsx';

interface IntroScreenProps {
  onGoogleSignIn: () => Promise<void>;
  signingIn: boolean;
  authError: string | null;
  darkMode: boolean;
  onToggleTheme: () => void;
}

const HERO_IMG = '/src/assets/images/hero_vault_illustration_1796291436829.jpg';

export const IntroScreen: React.FC<IntroScreenProps> = ({
  onGoogleSignIn,
  signingIn,
  authError,
  darkMode,
  onToggleTheme,
}) => {
  const [imgFailed, setImgFailed] = useState(false);

  return (
    <div className="min-h-screen bg-[#F8FAFC] dark:bg-[#07101D] text-[#0B192C] dark:text-slate-100 flex flex-col overflow-x-clip">
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-30 border-b border-slate-200/80 dark:border-slate-800/80 bg-[#F8FAFC]/95 dark:bg-[#07101D]/95">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-8 px-5 sm:px-8 h-16">
          {/* Zone 1: Single-line Brand Wordmark */}
          <a
            href="#top"
            className="flex items-center gap-2.5 font-display text-base font-extrabold tracking-tight text-[#0B192C] dark:text-white whitespace-nowrap shrink-0"
          >
            <img
              src="/icon.svg"
              alt="RIKZEN DOCUMENT logo"
              className="h-7 w-7 rounded-lg shrink-0"
            />
            <span>RIKZEN DOCUMENT</span>
          </a>

          {/* Zone 2: Concise single-line nav links */}
          <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-slate-600 dark:text-slate-300">
            <a
              href="#categories"
              className="hover:text-[#0B192C] dark:hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              Categories
            </a>
            <a
              href="#security"
              className="hover:text-[#0B192C] dark:hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              Privacy
            </a>
            <a
              href="#access"
              className="hover:text-[#0B192C] dark:hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              Anywhere Access
            </a>
          </nav>

          {/* Zone 3: Single primary action */}
          <div className="flex items-center shrink-0">
            <button
              type="button"
              onClick={() => void onGoogleSignIn()}
              disabled={signingIn}
              className="inline-flex items-center gap-2 rounded-xl bg-[#0B192C] dark:bg-white px-4 py-2 text-sm font-semibold text-white dark:text-[#0B192C] hover:opacity-90 transition cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-60"
            >
              <span>{signingIn ? 'Signing in...' : 'Get Started'}</span>
              <ArrowRight className="h-4 w-4 shrink-0" />
            </button>
          </div>
        </div>
      </header>

      {/* Main Hero Section */}
      <main id="top" className="flex-1">
        <section className="mx-auto max-w-7xl px-5 sm:px-8 pt-10 pb-16 lg:pt-16 lg:pb-24">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-stretch">
            {/* Left Copy & Google Auth Column */}
            <div className="lg:col-span-6 flex flex-col justify-center">
              <p className="text-xs font-medium tracking-wide text-slate-500 dark:text-slate-400">
                Personal Document Vault · Private Storage · Google Sign-In
              </p>

              <h1
                className="mt-4 font-display text-4xl sm:text-5xl font-extrabold tracking-tight text-[#0B192C] dark:text-white leading-[1.1]"
                style={{ textWrap: 'balance' }}
              >
                Your Documents, One Secure Place.
              </h1>

              <p className="mt-5 text-base sm:text-lg leading-relaxed text-slate-600 dark:text-slate-300 max-w-xl">
                Store and manage your important documents anytime, anywhere. Organize Aadhaar,
                PAN, Passport, marksheets, banking, and medical records in a clean private vault.
              </p>

              <p className="mt-3 text-sm font-medium text-slate-500 dark:text-slate-400">
                Your Documents. Your Privacy. Always Accessible.
              </p>

              {authError && (
                <div
                  role="alert"
                  className="mt-6 rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/50 px-4 py-3 text-sm text-rose-700 dark:text-rose-300"
                >
                  {authError}
                </div>
              )}

              <div className="mt-8 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => void onGoogleSignIn()}
                  disabled={signingIn}
                  className="inline-flex min-h-[48px] items-center justify-center gap-3 rounded-xl bg-[#0B192C] dark:bg-white px-6 py-3 text-sm font-semibold text-white dark:text-[#0B192C] hover:opacity-92 transition cursor-pointer whitespace-nowrap disabled:opacity-60"
                >
                  <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                    <path
                      fill="currentColor"
                      d="M21.35 11.1h-9.18v2.98h5.27c-.23 1.47-1.71 4.31-5.27 4.31-3.17 0-5.76-2.62-5.76-5.86s2.59-5.86 5.76-5.86c1.81 0 3.01.77 3.7 1.43l2.52-2.43C16.77 4.16 14.68 3.2 12.17 3.2 7.21 3.2 3.2 7.21 3.2 12.17s4.01 8.97 8.97 8.97c5.18 0 8.61-3.64 8.61-8.77 0-.59-.07-1.04-.15-1.27z"
                    />
                  </svg>
                  <span>{signingIn ? 'Connecting with Google...' : 'Continue with Google'}</span>
                </button>

                <PWAInstallButton />

                <button
                  type="button"
                  onClick={onToggleTheme}
                  aria-label="Toggle color theme"
                  className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1A2B] text-slate-600 dark:text-slate-300 hover:text-[#0B192C] dark:hover:text-white transition cursor-pointer"
                >
                  {darkMode ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
                </button>
              </div>

              <div className="mt-8 pt-6 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center gap-x-6 gap-y-2 text-xs text-slate-500 dark:text-slate-400">
                <span>No passwords to remember</span>
                <span aria-hidden="true">·</span>
                <span>PDF, JPG, PNG, WEBP, DOC, DOCX, MP4</span>
                <span aria-hidden="true">·</span>
                <span>Up to 500 MB per file</span>
              </div>
            </div>

            {/* Right Vault Illustration */}
            <div className="lg:col-span-6 flex">
              <div className="relative w-full overflow-hidden rounded-3xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1A2B] flex flex-col justify-between">
                <div className="relative w-full flex-1 min-h-[280px] sm:min-h-[360px]">
                  {!imgFailed ? (
                    <img
                      src={HERO_IMG}
                      alt="RIKZEN DOCUMENT architectural vault with floating translucent documents and cloud archive"
                      referrerPolicy="no-referrer"
                      decoding="async"
                      onError={() => setImgFailed(true)}
                      className="h-full w-full object-cover lg:h-full"
                    />
                  ) : (
                    <div className="flex h-full min-h-[320px] w-full flex-col items-center justify-center bg-gradient-to-br from-[#0B192C] to-[#1E3A5F] p-8 text-white">
                      <FolderLock className="h-14 w-14 opacity-90" />
                      <p className="mt-4 font-display text-lg font-bold">RIKZEN DOCUMENT</p>
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-4 border-t border-slate-200 dark:border-slate-800 px-6 py-4 bg-white dark:bg-[#0E1A2B]">
                  <div>
                    <p className="text-sm font-semibold text-[#0B192C] dark:text-white">
                      13 Ready-Made Vault Folders
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Aadhaar · PAN · Passport · Marksheets · Medical · Property
                    </p>
                  </div>
                  <span className="font-mono text-xs font-medium text-slate-500 dark:text-slate-400 tabular-nums">
                    500 GB Vault
                  </span>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Three-Column Structured Capabilities Strip */}
        <section
          id="categories"
          className="border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B1524]"
        >
          <div className="mx-auto max-w-7xl px-5 sm:px-8 py-16">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-10">
              <div id="security" className="space-y-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-slate-100 dark:bg-slate-800/80 text-[#0B192C] dark:text-white">
                  <ShieldCheck className="h-5 w-5" />
                </div>
                <h2 className="font-display text-lg font-bold text-[#0B192C] dark:text-white">
                  Private Account Isolation
                </h2>
                <p className="text-sm leading-relaxed text-slate-600 dark:text-slate-300">
                  Every folder and file is scoped strictly to your verified Google account. Files
                  are stored privately outside public paths and accessed only via expiring signed
                  links.
                </p>
              </div>

              <div className="space-y-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-slate-100 dark:bg-slate-800/80 text-[#0B192C] dark:text-white">
                  <Lock className="h-5 w-5" />
                </div>
                <h2 className="font-display text-lg font-bold text-[#0B192C] dark:text-white">
                  Safe Organization & Recovery
                </h2>
                <p className="text-sm leading-relaxed text-slate-600 dark:text-slate-300">
                  Start immediately with 13 essential personal categories plus unlimited custom
                  folders. Soft deletion protects files in your Recycle Bin before permanent
                  removal.
                </p>
              </div>

              <div id="access" className="space-y-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-slate-100 dark:bg-slate-800/80 text-[#0B192C] dark:text-white">
                  <Smartphone className="h-5 w-5" />
                </div>
                <h2 className="font-display text-lg font-bold text-[#0B192C] dark:text-white">
                  Built for Desktop & Mobile
                </h2>
                <p className="text-sm leading-relaxed text-slate-600 dark:text-slate-300">
                  Preview PDFs directly in-app, zoom high-resolution scans full-screen, export
                  multiple files as a ZIP archive, and install RIKZEN DOCUMENT on your home screen.
                </p>
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-slate-200 dark:border-slate-800 py-6">
        <div className="mx-auto flex max-w-7xl flex-col sm:flex-row items-center justify-between gap-3 px-5 sm:px-8 text-xs text-slate-500 dark:text-slate-400">
          <span>RIKZEN DOCUMENT · Your Documents. Your Privacy. Always Accessible.</span>
          <span>Private Document Management</span>
        </div>
      </footer>
    </div>
  );
};
