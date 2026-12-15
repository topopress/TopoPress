import { Download, FileImage, Printer, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { RenderedPrintSheet } from '../utils/exporters';
import { exportPrintPdf, exportPrintPng } from '../utils/exporters';
import type { PrintLayoutConfig } from '../types/map';

interface PrintPreviewModalProps {
  sheet: RenderedPrintSheet | null;
  config: PrintLayoutConfig;
  onClose: () => void;
}

export function PrintPreviewModal({ sheet, config, onClose }: PrintPreviewModalProps) {
  const [previewUrl, setPreviewUrl] = useState<string>('');
  const [isExporting, setIsExporting] = useState(false);

  useEffect(() => {
    if (!sheet) {
      setPreviewUrl('');
      return;
    }
    setPreviewUrl(sheet.canvas.toDataURL('image/png'));
  }, [sheet]);

  if (!sheet) return null;

  const handleDownloadPdf = async () => {
    setIsExporting(true);
    try {
      await exportPrintPdf(sheet, config.title || 'topopress_map');
    } finally {
      setIsExporting(false);
    }
  };

  const handleDownloadPng = async () => {
    setIsExporting(true);
    try {
      await exportPrintPng(sheet, config.title || 'topopress_map');
    } finally {
      setIsExporting(false);
    }
  };

  const handleBrowserPrint = () => {
    window.print();
  };

  return (
    <div
      className="fixed inset-0 z-[1000] bg-slate-950/65 dark:bg-slate-950/80 flex items-center justify-center p-4 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="print-preview-heading"
    >
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg shadow-xl w-full max-w-5xl max-h-[92vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
          <div className="min-w-0">
            <h2 id="print-preview-heading" className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
              Print Sheet Preview — {config.title || 'Untitled Map Sheet'}
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums mt-0.5">
              {config.unitSystem === 'imperial'
                ? `${sheet.paperWidthIn.toFixed(2)} × ${sheet.paperHeightIn.toFixed(2)} in`
                : `${Math.round(sheet.paperWidthIn * 25.4)} × ${Math.round(sheet.paperHeightIn * 25.4)} mm`}{' '}
              · Scale 1:{config.scaleDenominator.toLocaleString()} · {config.crs.code} · Zoom{' '}
              {sheet.zoomUsed} · {Math.round(sheet.effectiveDpi)} DPI
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close preview"
            className="p-1.5 text-slate-400 dark:text-slate-500 hover:text-slate-700 dark:hover:text-slate-200 rounded transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Sheet Preview Canvas Well (paper remains white) */}
        <div className="flex-1 overflow-auto bg-slate-100 dark:bg-slate-950 p-6 flex items-center justify-center">
          <div id="print-sheet-target" className="bg-white shadow-md border border-slate-300 dark:border-slate-700">
            {previewUrl && (
              <img
                src={previewUrl}
                alt={`Rendered print map sheet for ${config.title || 'selected area'}`}
                className="max-h-[66vh] max-w-full w-auto h-auto block"
              />
            )}
          </div>
        </div>

        {/* Action Footer */}
        <div className="px-5 py-3.5 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Print PDF at <span className="font-mono font-medium text-slate-700 dark:text-slate-200">100% / Actual Size</span>{' '}
            to preserve true 1:{config.scaleDenominator.toLocaleString()} physical scale.
          </p>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={handleBrowserPrint}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" />
              Print Dialog
            </button>
            <button
              type="button"
              onClick={handleDownloadPng}
              disabled={isExporting}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <FileImage className="w-3.5 h-3.5" />
              Download PNG
            </button>
            <button
              type="button"
              onClick={handleDownloadPdf}
              disabled={isExporting}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 dark:bg-blue-600 dark:hover:bg-blue-500 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Download Scaled PDF
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
