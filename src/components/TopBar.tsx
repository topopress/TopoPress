import type { WorkspaceTab } from '../types/map';

interface TopBarProps {
  activeTab: WorkspaceTab;
  onTabChange: (tab: WorkspaceTab) => void;
  onOpenPrintPreview: () => void;
  isRenderingPrint: boolean;
}

const NAV_ITEMS: Array<{ id: WorkspaceTab; label: string }> = [
  { id: 'layers', label: 'Layers' },
  { id: 'print', label: 'Print Layout' },
  { id: 'export', label: 'Tile Export' },
  { id: 'contours', label: 'Contours' },
  { id: 'parcels', label: 'Parcels' },
];

export function TopBar({
  activeTab,
  onTabChange,
  onOpenPrintPreview,
  isRenderingPrint,
}: TopBarProps) {
  return (
    <header className="h-14 shrink-0 bg-white border-b border-slate-200 px-6 flex items-center justify-between gap-8 z-30">
      {/* Zone 1: Single-element Brand Wordmark */}
      <span className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
        TopoPress
      </span>

      {/* Zone 2: 4 clean single-line navigation links */}
      <nav aria-label="Workspace modes" className="flex items-center gap-6 h-full overflow-x-auto">
        {NAV_ITEMS.map((item) => {
          const isActive = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onTabChange(item.id)}
              className={`relative h-full inline-flex items-center text-sm font-medium whitespace-nowrap shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 ${
                isActive ? 'text-slate-900' : 'text-slate-500 hover:text-slate-900'
              }`}
            >
              {item.label}
              {isActive && (
                <span className="absolute bottom-0 left-0 right-0 h-0.5 bg-blue-700" />
              )}
            </button>
          );
        })}
      </nav>

      {/* Zone 3: Single Primary Action */}
      <div className="shrink-0">
        <button
          type="button"
          onClick={onOpenPrintPreview}
          disabled={isRenderingPrint}
          className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 cursor-pointer"
        >
          {isRenderingPrint ? 'Rendering Sheet…' : 'Preview Print'}
        </button>
      </div>
    </header>
  );
}
