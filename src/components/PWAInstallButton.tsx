import React, { useState } from 'react';
import { Download, Share, Smartphone, WifiOff, X } from 'lucide-react';
import { useOnlineStatus, usePWAInstall } from '../hooks/usePWAInstall.ts';

interface InstallButtonProps {
  compact?: boolean;
  fullWidth?: boolean;
}

export const PWAInstallButton: React.FC<InstallButtonProps> = ({
  compact = false,
  fullWidth = false,
}) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) return null;

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => void install()}
        className={`inline-flex items-center justify-center gap-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#13233A] px-3.5 py-2 text-xs font-semibold text-[#0B192C] dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-[#1A2F4D] transition cursor-pointer whitespace-nowrap shrink-0 ${
          fullWidth ? 'w-full' : ''
        }`}
      >
        <Download className="h-3.5 w-3.5 shrink-0" />
        <span>{compact ? 'Install' : 'Install App'}</span>
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className={`inline-flex items-center justify-center gap-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#13233A] px-3.5 py-2 text-xs font-semibold text-[#0B192C] dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-[#1A2F4D] transition cursor-pointer whitespace-nowrap shrink-0 ${
            fullWidth ? 'w-full' : ''
          }`}
        >
          <Smartphone className="h-3.5 w-3.5 shrink-0" />
          <span>{compact ? 'Install' : 'Install on iOS'}</span>
        </button>

        {showIOSGuide && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4"
            role="dialog"
            aria-modal="true"
            aria-label="Install RIKZEN DOCUMENT on iOS"
          >
            <div className="w-full max-w-sm rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1A2B] p-6">
              <div className="flex items-center justify-between gap-4">
                <h3 className="font-display text-base font-bold text-[#0B192C] dark:text-white">
                  Install on iPhone or iPad
                </h3>
                <button
                  type="button"
                  onClick={() => setShowIOSGuide(false)}
                  aria-label="Close install instructions"
                  className="rounded-lg p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <ol className="mt-4 space-y-3 text-sm text-slate-600 dark:text-slate-300">
                <li className="flex items-start gap-2.5">
                  <span className="font-mono text-xs font-semibold text-[#0B192C] dark:text-white mt-0.5">
                    01.
                  </span>
                  <span>
                    Tap the <strong className="inline-flex items-center gap-1 text-[#0B192C] dark:text-white"><Share className="h-3.5 w-3.5" /> Share</strong> button in Safari&apos;s toolbar.
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <span className="font-mono text-xs font-semibold text-[#0B192C] dark:text-white mt-0.5">
                    02.
                  </span>
                  <span>
                    Scroll down and select <strong className="text-[#0B192C] dark:text-white">Add to Home Screen</strong>.
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <span className="font-mono text-xs font-semibold text-[#0B192C] dark:text-white mt-0.5">
                    03.
                  </span>
                  <span>
                    Tap <strong className="text-[#0B192C] dark:text-white">Add</strong> to launch RIKZEN DOCUMENT in standalone app mode.
                  </span>
                </li>
              </ol>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="mt-6 w-full rounded-xl bg-[#0B192C] dark:bg-white py-2.5 text-sm font-semibold text-white dark:text-[#0B192C] hover:opacity-90 transition cursor-pointer"
              >
                Done
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
};

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();
  if (isOnline) return null;

  return (
    <div
      role="status"
      className="fixed bottom-20 left-4 md:bottom-6 md:left-6 z-50 flex items-center gap-2 rounded-xl border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/90 px-3.5 py-2 text-xs font-semibold text-amber-900 dark:text-amber-100 shadow-lg"
    >
      <WifiOff className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
      <span>Offline — Document uploads and downloads require a connection.</span>
    </div>
  );
};
