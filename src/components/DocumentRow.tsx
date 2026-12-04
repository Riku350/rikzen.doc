import React from 'react';
import {
  CheckSquare,
  Download,
  Eye,
  FileImage,
  FileText,
  Film,
  FolderInput,
  Square,
  Star,
  Trash2,
} from 'lucide-react';
import {
  formatBytes,
  formatTimestamp,
  isImageExtension,
  isPdfExtension,
  isVideoExtension,
  resolveDocumentExtension,
  type VaultDocument,
} from '../types/vault.ts';

interface DocumentRowProps {
  docItem: VaultDocument;
  folderName: string;
  selected?: boolean;
  selectable?: boolean;
  onToggleSelect?: (id: string) => void;
  onPreview: (doc: VaultDocument) => void;
  onDownload: (doc: VaultDocument) => void;
  onToggleFavorite: (doc: VaultDocument) => void;
  onMove: (doc: VaultDocument) => void;
  onDelete: (doc: VaultDocument) => void;
}

export const DocumentRow: React.FC<DocumentRowProps> = React.memo(({
  docItem,
  folderName,
  selected = false,
  selectable = false,
  onToggleSelect,
  onPreview,
  onDownload,
  onToggleFavorite,
  onMove,
  onDelete,
}) => {
  const trueExt = resolveDocumentExtension(docItem);
  const isImg = isImageExtension(trueExt);
  const isPdf = isPdfExtension(trueExt);
  const isVid = isVideoExtension(trueExt);

  return (
    <div
      className={`group flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3.5 transition-colors ${
        selected
          ? 'bg-blue-50/70 dark:bg-blue-950/30'
          : 'hover:bg-slate-50/80 dark:hover:bg-slate-800/40'
      }`}
    >
      <div className="flex items-center gap-3 min-w-0 flex-1">
        {selectable && onToggleSelect && (
          <button
            type="button"
            onClick={() => onToggleSelect(docItem.id)}
            aria-label={selected ? `Deselect ${docItem.name}` : `Select ${docItem.name}`}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-slate-400 hover:text-[#0B192C] dark:hover:text-white cursor-pointer"
          >
            {selected ? (
              <CheckSquare className="h-4.5 w-4.5 text-[#2563EB] dark:text-blue-400" />
            ) : (
              <Square className="h-4.5 w-4.5" />
            )}
          </button>
        )}

        <button
          type="button"
          onClick={() => onPreview(docItem)}
          className="flex items-center gap-3 min-w-0 flex-1 text-left cursor-pointer"
        >
          <div
            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
              isPdf
                ? 'bg-rose-50 dark:bg-rose-950/50 text-rose-600 dark:text-rose-400'
                : isImg
                  ? 'bg-blue-50 dark:bg-blue-950/50 text-blue-600 dark:text-blue-400'
                  : isVid
                    ? 'bg-indigo-50 dark:bg-indigo-950/50 text-indigo-600 dark:text-indigo-400'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
            }`}
          >
            {isImg ? (
              <FileImage className="h-5 w-5" />
            ) : isVid ? (
              <Film className="h-5 w-5" />
            ) : (
              <FileText className="h-5 w-5" />
            )}
          </div>

          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold text-[#0B192C] dark:text-white group-hover:text-[#2563EB] dark:group-hover:text-blue-400 transition-colors">
              {docItem.name}
            </p>
            <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400">
              <span className="truncate max-w-[140px]">{folderName}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono uppercase">{trueExt}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">{formatBytes(docItem.fileSize)}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">{formatTimestamp(docItem.createdAt)}</span>
            </div>
            {docItem.description && (
              <p className="mt-1 truncate text-xs text-slate-500 dark:text-slate-400 max-w-xl">
                {docItem.description}
              </p>
            )}
          </div>
        </button>
      </div>

      {/* Action Buttons */}
      <div className="flex items-center justify-end gap-1 shrink-0 pl-12 sm:pl-0">
        <button
          type="button"
          onClick={() => onToggleFavorite(docItem)}
          aria-label={docItem.isFavorite ? 'Remove favorite' : 'Add to favorites'}
          title={docItem.isFavorite ? 'Remove from favorites' : 'Add to favorites'}
          className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-400 hover:text-amber-500 hover:bg-slate-100 dark:hover:bg-slate-800 transition cursor-pointer"
        >
          <Star
            className={`h-4 w-4 ${docItem.isFavorite ? 'fill-amber-400 text-amber-500' : ''}`}
          />
        </button>
        <button
          type="button"
          onClick={() => onPreview(docItem)}
          aria-label={`Preview ${docItem.name}`}
          title="Preview"
          className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 dark:text-slate-400 hover:text-[#0B192C] dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition cursor-pointer"
        >
          <Eye className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={() => onDownload(docItem)}
          aria-label={`Download ${docItem.name}`}
          title="Download"
          className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 dark:text-slate-400 hover:text-[#0B192C] dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition cursor-pointer"
        >
          <Download className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={() => onMove(docItem)}
          aria-label={`Move ${docItem.name}`}
          title="Move to folder"
          className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 dark:text-slate-400 hover:text-[#0B192C] dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition cursor-pointer"
        >
          <FolderInput className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={() => onDelete(docItem)}
          aria-label={`Delete ${docItem.name}`}
          title="Move to Recycle Bin"
          className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 dark:text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition cursor-pointer"
        >
          <Trash2 className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
});
DocumentRow.displayName = 'DocumentRow';
