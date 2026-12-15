import { X } from 'lucide-react';
import { useState } from 'react';
import type { BaseLayerSource } from '../types/map';

interface CustomSourceModalProps {
  open: boolean;
  onClose: () => void;
  onAddSource: (source: BaseLayerSource) => void;
}

export function CustomSourceModal({ open, onClose, onAddSource }: CustomSourceModalProps) {
  const [name, setName] = useState('');
  const [template, setTemplate] = useState('');
  const [attribution, setAttribution] = useState('');
  const [maxZoom, setMaxZoom] = useState(18);
  const [format, setFormat] = useState<'png' | 'jpg'>('png');
  const [error, setError] = useState('');

  if (!open) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = name.trim();
    const cleanTpl = template.trim();

    if (!cleanName) {
      setError('Enter a layer name.');
      return;
    }
    if (!cleanTpl.startsWith('https://')) {
      setError('Tile URL template must begin with https://');
      return;
    }
    if (!cleanTpl.includes('{z}') || !cleanTpl.includes('{x}') || (!cleanTpl.includes('{y}') && !cleanTpl.includes('{-y}'))) {
      setError('Tile URL must contain {z}, {x}, and {y} (or {-y} for TMS) placeholders.');
      return;
    }

    onAddSource({
      id: `custom_${Date.now()}`,
      name: cleanName,
      provider: 'Custom XYZ / TMS',
      description: cleanTpl.replace(/^https:\/\//, '').slice(0, 64),
      attribution: attribution.trim() || 'Custom Tile Source',
      minZoom: 1,
      maxZoom: Math.max(1, Math.min(20, maxZoom)),
      format,
      isCustom: true,
      customTemplate: cleanTpl,
    });

    setName('');
    setTemplate('');
    setAttribution('');
    setError('');
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-[1000] bg-slate-950/60 dark:bg-slate-950/75 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="custom-source-title"
    >
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg shadow-xl w-full max-w-md overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <h2 id="custom-source-title" className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Add Custom Map Source
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="p-1 text-slate-400 dark:text-slate-500 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          {error && (
            <div className="px-3 py-2 text-xs text-rose-700 dark:text-rose-200 bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800/80 rounded">
              {error}
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Source Name</label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. CalTopo Scanned 7.5' Quads"
              className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 border border-slate-300 dark:border-slate-700 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              HTTPS XYZ / TMS Tile Template
            </label>
            <input
              type="url"
              value={template}
              onChange={(e) => setTemplate(e.target.value)}
              placeholder="https://tile.example.org/{z}/{x}/{y}.png"
              className="w-full px-3 py-2 text-xs font-mono bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 border border-slate-300 dark:border-slate-700 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
              Supports <span className="font-mono">{'{z}'}</span>, <span className="font-mono">{'{x}'}</span>,{' '}
              <span className="font-mono">{'{y}'}</span>, <span className="font-mono">{'{-y}'}</span> (TMS), and{' '}
              <span className="font-mono">{'{s}'}</span>.
            </p>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Max Zoom</label>
              <input
                type="number"
                min={1}
                max={20}
                value={maxZoom}
                onChange={(e) => setMaxZoom(Number(e.target.value))}
                className="w-full px-3 py-2 text-xs font-mono tabular-nums bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Image Format</label>
              <select
                value={format}
                onChange={(e) => setFormat(e.target.value as 'png' | 'jpg')}
                className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
              >
                <option value="png">PNG</option>
                <option value="jpg">JPEG</option>
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Attribution</label>
            <input
              type="text"
              value={attribution}
              onChange={(e) => setAttribution(e.target.value)}
              placeholder="© Data provider"
              className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 border border-slate-300 dark:border-slate-700 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>

          <div className="pt-2 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 text-xs font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 dark:bg-blue-600 dark:hover:bg-blue-500 rounded-md cursor-pointer"
            >
              Add Source
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
