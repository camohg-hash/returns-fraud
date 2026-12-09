import { Keyboard, Lock, X } from 'lucide-react';
import {
  SHORTCUT_CATALOG,
  type ShortcutCatalogEntry,
} from '../engine/keyboardShortcuts';
import {
  canAccessWorkspaceView,
  canPerformMutation,
  type AuthenticatedUser,
  type WorkspaceViewId,
} from '../engine/rbac';

interface ShortcutHelpModalProps {
  open: boolean;
  currentUser: AuthenticatedUser;
  activeView: WorkspaceViewId;
  onClose: () => void;
  onNavigateView: (view: WorkspaceViewId) => void;
}

const GROUPS: Array<ShortcutCatalogEntry['group']> = [
  'Workspace Views',
  'Review Queue Triage',
  'General',
];

function Keycap({ label }: { label: string }) {
  return (
    <kbd className="inline-flex items-center justify-center min-w-[22px] h-5 px-1.5 font-mono text-[11px] font-medium text-neutral-100 bg-black border border-neutral-700 rounded-sm tabular-nums">
      {label}
    </kbd>
  );
}

export function ShortcutHelpModal({
  open,
  currentUser,
  activeView,
  onClose,
  onNavigateView,
}: ShortcutHelpModalProps) {
  if (!open) return null;

  const canOverride = canPerformMutation(currentUser, 'queue:override_decision');
  const canFlag = canPerformMutation(currentUser, 'queue:flag');

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80"
      role="dialog"
      aria-modal="true"
      aria-labelledby="shortcut-help-modal-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl max-h-[85vh] flex flex-col bg-neutral-950 border border-neutral-800 rounded-md overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="px-5 py-3.5 border-b border-neutral-800 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <Keyboard size={16} className="text-neutral-300 shrink-0" aria-hidden="true" />
            <div className="min-w-0">
              <h2
                id="shortcut-help-modal-title"
                className="font-display text-sm font-semibold text-white truncate"
              >
                Keyboard Shortcuts
              </h2>
              <p className="text-[11px] text-neutral-400 truncate">
                Global view switching and rapid Review Queue triage controls
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close keyboard shortcuts"
            className="p-1.5 text-neutral-400 hover:text-white hover:bg-neutral-900 rounded-md transition-colors cursor-pointer shrink-0"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        {/* Shortcut Groups */}
        <div className="flex-1 overflow-y-auto divide-y divide-neutral-800">
          {GROUPS.map((groupName) => {
            const entries = SHORTCUT_CATALOG.filter((entry) => entry.group === groupName);
            return (
              <section key={groupName} className="p-5 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="font-display text-xs font-semibold text-neutral-300 tracking-wide uppercase">
                    {groupName}
                  </h3>
                  {groupName === 'Review Queue Triage' && activeView !== 'queue' && (
                    <span className="text-[11px] text-neutral-500">
                      Active in Review Queue
                    </span>
                  )}
                  {groupName === 'Review Queue Triage' && !canOverride && (
                    <span className="text-[11px] text-amber-400">
                      Read-only · Platform Administrator required for changes
                    </span>
                  )}
                </div>

                <div className="divide-y divide-neutral-800/70 border border-neutral-800 rounded-md bg-black/40">
                  {entries.map((entry) => {
                    const isViewLocked = Boolean(
                      entry.view && !canAccessWorkspaceView(currentUser, entry.view)
                    );
                    const isActionRestricted = Boolean(
                      (entry.requiresOverridePermission && !canOverride) ||
                        (entry.requiresFlagPermission && !canFlag)
                    );
                    const isClickableView = Boolean(entry.view && !isViewLocked);
                    const isCurrentView = Boolean(entry.view && entry.view === activeView);

                    return (
                      <div
                        key={entry.id}
                        className={`px-3.5 py-2.5 flex items-center justify-between gap-4 text-xs ${
                          isViewLocked || isActionRestricted ? 'opacity-60' : ''
                        }`}
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex items-center gap-2">
                            {isClickableView && entry.view ? (
                              <button
                                type="button"
                                onClick={() => {
                                  onNavigateView(entry.view!);
                                  onClose();
                                }}
                                className="font-medium text-white hover:underline underline-offset-2 cursor-pointer text-left"
                              >
                                {entry.label}
                              </button>
                            ) : (
                              <span className="font-medium text-neutral-100">
                                {entry.label}
                              </span>
                            )}
                            {isCurrentView && (
                              <span className="font-mono text-[10px] text-emerald-400">
                                active
                              </span>
                            )}
                            {(isViewLocked || isActionRestricted) && (
                              <Lock
                                size={11}
                                className="text-neutral-500 shrink-0"
                                aria-hidden="true"
                              />
                            )}
                          </div>
                          <p className="text-[11px] text-neutral-400 leading-snug">
                            {entry.description}
                          </p>
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          {entry.keys.map((k, idx) => (
                            <span key={`${entry.id}-${k}`} className="inline-flex items-center gap-1">
                              {idx > 0 && (
                                <span className="text-[10px] text-neutral-600 font-mono">
                                  {entry.scope === 'global' && entry.keys[0] === 'Ctrl' ? '+' : '/'}
                                </span>
                              )}
                              <Keycap label={k} />
                            </span>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-neutral-800 bg-black flex items-center justify-between gap-3 text-[11px] text-neutral-400 shrink-0">
          <span>
            Single-key shortcuts pause automatically while typing in search bars or forms.
          </span>
          <span className="inline-flex items-center gap-1.5 shrink-0">
            <Keycap label="Esc" />
            <span>to close</span>
          </span>
        </div>
      </div>
    </div>
  );
}
