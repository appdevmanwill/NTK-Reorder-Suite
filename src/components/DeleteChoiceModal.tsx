import React, { useState } from 'react';
import { HardDrive, Trash2, X } from 'lucide-react';
import type { DeleteBehavior, RecordingItem } from '../types';

interface DeleteChoiceModalProps {
  recording: RecordingItem;
  onConfirm: (mode: Exclude<DeleteBehavior, 'ask'>, rememberChoice: boolean) => void;
  onCancel: () => void;
}

export const DeleteChoiceModal: React.FC<DeleteChoiceModalProps> = ({
  recording,
  onConfirm,
  onCancel,
}) => {
  const [remember, setRemember] = useState(false);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="delete-modal-title"
      className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
    >
      <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl p-5 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 id="delete-modal-title" className="text-base font-semibold text-slate-900 dark:text-slate-100">
              How do you want to delete this recording?
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 truncate">
              “{recording.title}”
            </p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label="Cancel delete"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {recording.localFilePath && (
          <div className="text-[11px] font-mono text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg px-3 py-2 break-all">
            File on device: {recording.localFilePath}
          </div>
        )}

        <div className="space-y-2.5">
          <button
            type="button"
            onClick={() => onConfirm('app-only', remember)}
            className="w-full text-left p-3.5 rounded-xl border border-slate-200 dark:border-slate-700 hover:border-blue-500 hover:bg-blue-50/50 dark:hover:bg-blue-950/30 transition-colors cursor-pointer"
          >
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
              <HardDrive className="w-4 h-4 text-blue-600 dark:text-sky-400 shrink-0" />
              Remove from Recorder list only
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 pl-6">
              Moves entry to app Trash, while keeping your saved audio file safe in your PC/device folder.
            </p>
          </button>

          <button
            type="button"
            onClick={() => onConfirm('app-and-disk', remember)}
            className="w-full text-left p-3.5 rounded-xl border border-red-200 dark:border-red-900/70 hover:border-red-500 hover:bg-red-50/60 dark:hover:bg-red-950/30 transition-colors cursor-pointer"
          >
            <div className="flex items-center gap-2 text-sm font-semibold text-red-700 dark:text-red-300">
              <Trash2 className="w-4 h-4 shrink-0" />
              Delete from Recorder AND PC/Device
            </div>
            <p className="text-xs text-red-600/80 dark:text-red-300/80 mt-0.5 pl-6">
              Moves entry to Trash and removes the actual audio file from your PC/device storage when deleted.
            </p>
          </button>
        </div>

        <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 pt-1 cursor-pointer">
          <input
            type="checkbox"
            checked={remember}
            onChange={(e) => setRemember(e.target.checked)}
            className="h-4 w-4 rounded accent-blue-600"
          />
          Remember my choice for future deletes (changeable in Settings)
        </label>
      </div>
    </div>
  );
};
