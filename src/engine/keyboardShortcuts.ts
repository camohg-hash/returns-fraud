import type { WorkspaceViewId } from './rbac.ts';

export type ShortcutScope = 'global' | 'queue';

export type ShortcutAction =
  | { type: 'switch_view'; view: WorkspaceViewId; shortcutLabel: string }
  | { type: 'toggle_help' }
  | { type: 'close_help' }
  | { type: 'queue_approve' }
  | { type: 'queue_deny' }
  | { type: 'queue_flag' }
  | { type: 'queue_next' }
  | { type: 'queue_prev' }
  | { type: 'queue_toggle_check' }
  | { type: 'queue_toggle_expand' }
  | { type: 'queue_clear_selection' };

export interface ViewShortcutBinding {
  digit: '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9';
  view: WorkspaceViewId;
  label: string;
  keys: string;
  compactKeys: string;
}

export interface ShortcutCatalogEntry {
  id: string;
  scope: ShortcutScope;
  group: 'Workspace Views' | 'Review Queue Triage' | 'General';
  keys: string[];
  label: string;
  description: string;
  view?: WorkspaceViewId;
  requiresOverridePermission?: boolean;
  requiresFlagPermission?: boolean;
}

export const VIEW_SHORTCUT_BINDINGS: readonly ViewShortcutBinding[] = [
  // Numbered in the order the views appear in the sidebar. Email Reports and Rules are tabs of the Admin Panel.
  { digit: '1', view: 'queue', label: 'Review Queue', keys: 'Ctrl+1', compactKeys: '^1' },
  { digit: '2', view: 'risk_overview', label: 'Risk Overview', keys: 'Ctrl+2', compactKeys: '^2' },
  { digit: '3', view: 'abuse_refund', label: 'Abuse & Refund Intel', keys: 'Ctrl+3', compactKeys: '^3' },
  { digit: '4', view: 'events_hub', label: 'Event Hub', keys: 'Ctrl+4', compactKeys: '^4' },
  { digit: '5', view: 'evaluator', label: 'Live Simulator', keys: 'Ctrl+5', compactKeys: '^5' },
  { digit: '6', view: 'audit_logs', label: 'Audit Logs', keys: 'Ctrl+6', compactKeys: '^6' },
  { digit: '7', view: 'images', label: 'Evidence Studio', keys: 'Ctrl+7', compactKeys: '^7' },
  { digit: '8', view: 'admin_panel', label: 'Admin Panel', keys: 'Ctrl+8', compactKeys: '^8' },
] as const;

const VIEW_BY_DIGIT = new Map<string, ViewShortcutBinding>(
  VIEW_SHORTCUT_BINDINGS.map((binding) => [binding.digit, binding])
);

const SHORTCUT_BY_VIEW = new Map<WorkspaceViewId, ViewShortcutBinding>(
  VIEW_SHORTCUT_BINDINGS.map((binding) => [binding.view, binding])
);

export function getViewShortcutBinding(view: WorkspaceViewId): ViewShortcutBinding | null {
  return SHORTCUT_BY_VIEW.get(view) ?? null;
}

export const SHORTCUT_CATALOG: readonly ShortcutCatalogEntry[] = [
  ...VIEW_SHORTCUT_BINDINGS.map(
    (b): ShortcutCatalogEntry => ({
      id: `nav-${b.view}`,
      scope: 'global',
      group: 'Workspace Views',
      keys: ['Ctrl', b.digit],
      label: b.label,
      description: `Switch directly to ${b.label} (also works with Alt+${b.digit})`,
      view: b.view,
    })
  ),
  {
    id: 'queue-approve',
    scope: 'queue',
    group: 'Review Queue Triage',
    keys: ['A'],
    label: 'Approve Selection',
    description: 'Approve all checked returns, or the active highlighted return if none are checked',
    requiresOverridePermission: true,
  },
  {
    id: 'queue-deny',
    scope: 'queue',
    group: 'Review Queue Triage',
    keys: ['D'],
    label: 'Deny Selection',
    description: 'Deny all checked returns, or the active highlighted return if none are checked',
    requiresOverridePermission: true,
  },
  {
    id: 'queue-flag',
    scope: 'queue',
    group: 'Review Queue Triage',
    keys: ['F'],
    label: 'Flag / Clear Suspicious',
    description: 'Flag checked returns (or toggle suspicious flag on the active return)',
    requiresFlagPermission: true,
  },
  {
    id: 'queue-nav-next',
    scope: 'queue',
    group: 'Review Queue Triage',
    keys: ['J', '↓'],
    label: 'Next Return',
    description: 'Move active highlight down to the next row in the filtered queue',
  },
  {
    id: 'queue-nav-prev',
    scope: 'queue',
    group: 'Review Queue Triage',
    keys: ['K', '↑'],
    label: 'Previous Return',
    description: 'Move active highlight up to the previous row in the filtered queue',
  },
  {
    id: 'queue-toggle-check',
    scope: 'queue',
    group: 'Review Queue Triage',
    keys: ['X'],
    label: 'Toggle Row Checkbox',
    description: 'Add or remove the active return from multi-row bulk selection',
  },
  {
    id: 'queue-toggle-expand',
    scope: 'queue',
    group: 'Review Queue Triage',
    keys: ['Enter'],
    label: 'Expand / Collapse Row',
    description: 'Toggle detailed signal breakdown and analyst notes for the active return',
  },
  {
    id: 'queue-clear-selection',
    scope: 'queue',
    group: 'Review Queue Triage',
    keys: ['Esc'],
    label: 'Clear Checked Rows',
    description: 'Deselect all checked rows in the Review Queue',
  },
  {
    id: 'general-help',
    scope: 'global',
    group: 'General',
    keys: ['?'],
    label: 'Toggle Shortcut Guide',
    description: 'Open or close this keyboard shortcut reference (also Ctrl+/)',
  },
  {
    id: 'general-close',
    scope: 'global',
    group: 'General',
    keys: ['Esc'],
    label: 'Close Overlay',
    description: 'Dismiss the keyboard shortcut guide',
  },
] as const;

export interface KeyEventLike {
  key: string;
  code?: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  repeat?: boolean;
  isComposing?: boolean;
}

export interface ShortcutMatchContext {
  activeView: WorkspaceViewId;
  isEditableTarget: boolean;
  isHelpModalOpen: boolean;
}

/**
 * Safely checks whether a DOM event originated inside an interactive text/form
 * element where single-key shortcuts must never intercept user typing.
 */
export function isEditableDomTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as {
    tagName?: unknown;
    isContentEditable?: unknown;
    getAttribute?: (name: string) => string | null;
    closest?: (selector: string) => unknown;
  };
  if (el.isContentEditable === true) return true;
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (typeof el.getAttribute === 'function' && el.getAttribute('role') === 'textbox') {
    return true;
  }
  if (typeof el.closest === 'function') {
    try {
      if (el.closest('input, textarea, select, [contenteditable="true"], [role="textbox"]')) {
        return true;
      }
    } catch {
      // Ignore selector errors on non-standard nodes
    }
  }
  return false;
}

function resolveDigitFromKeyEvent(event: KeyEventLike): string | null {
  if (/^[1-9]$/.test(event.key)) return event.key;
  if (event.code && /^Digit[1-9]$/.test(event.code)) {
    return event.code.slice(5);
  }
  return null;
}

/**
 * Pure dispatcher that resolves a keyboard event + workspace context into a
 * semantic ShortcutAction (or null when no shortcut applies).
 */
export function matchGlobalShortcut(
  event: KeyEventLike,
  context: ShortcutMatchContext
): ShortcutAction | null {
  if (event.isComposing) return null;

  const key = event.key;
  const lowerKey = key.toLowerCase();

  // 1. Escape closes help modal first (even from inside inputs)
  if (key === 'Escape' && context.isHelpModalOpen) {
    return { type: 'close_help' };
  }

  // 2. Ctrl+/ toggles help overlay globally
  if (
    event.ctrlKey &&
    !event.altKey &&
    !event.metaKey &&
    (key === '/' || event.code === 'Slash')
  ) {
    if (event.repeat) return null;
    return { type: 'toggle_help' };
  }

  // 3. Ctrl+1..9 (or Alt+1..9 fallback) switches workspace views globally
  const isViewModifier =
    (event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey) ||
    (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey);

  if (isViewModifier) {
    const digit = resolveDigitFromKeyEvent(event);
    if (digit) {
      const binding = VIEW_BY_DIGIT.get(digit);
      if (binding) {
        if (event.repeat) return null;
        return {
          type: 'switch_view',
          view: binding.view,
          shortcutLabel: event.altKey ? `Alt+${digit}` : `Ctrl+${digit}`,
        };
      }
    }
    return null;
  }

  // 4. Never intercept remaining shortcuts while typing in inputs/forms
  if (context.isEditableTarget) return null;

  // 5. '?' opens/toggles the keyboard shortcut reference
  if (key === '?' && !event.ctrlKey && !event.metaKey && !event.altKey) {
    if (event.repeat) return null;
    return { type: 'toggle_help' };
  }

  // 6. Do not trigger queue actions while the shortcut help modal is open
  if (context.isHelpModalOpen) return null;

  // 7. Review Queue single-key triage shortcuts (no Ctrl/Meta/Alt held)
  if (
    context.activeView === 'queue' &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey
  ) {
    if (key === 'Escape') {
      return { type: 'queue_clear_selection' };
    }
    if ((lowerKey === 'j' && !event.shiftKey) || key === 'ArrowDown') {
      return { type: 'queue_next' };
    }
    if ((lowerKey === 'k' && !event.shiftKey) || key === 'ArrowUp') {
      return { type: 'queue_prev' };
    }

    // Mutation / toggle actions ignore key repeat to prevent accidental double-triggers
    if (event.repeat) return null;

    if (lowerKey === 'a' && !event.shiftKey) {
      return { type: 'queue_approve' };
    }
    if (lowerKey === 'd' && !event.shiftKey) {
      return { type: 'queue_deny' };
    }
    if (lowerKey === 'f' && !event.shiftKey) {
      return { type: 'queue_flag' };
    }
    if (lowerKey === 'x' && !event.shiftKey) {
      return { type: 'queue_toggle_check' };
    }
    if (key === 'Enter' && !event.shiftKey) {
      return { type: 'queue_toggle_expand' };
    }
  }

  return null;
}

/**
 * Resolves which return request IDs should be targeted by Approve / Deny / Flag
 * shortcuts: all checked rows when multi-selected, otherwise the active row.
 */
export function resolveQueueShortcutTargetIds(
  checkedIds: readonly string[],
  activeRowId: string | null
): { targetIds: string[]; mode: 'checked' | 'active' | 'none' } {
  if (checkedIds.length > 0) {
    return { targetIds: [...checkedIds], mode: 'checked' };
  }
  if (activeRowId) {
    return { targetIds: [activeRowId], mode: 'active' };
  }
  return { targetIds: [], mode: 'none' };
}

/**
 * Computes the next or previous request ID in the currently filtered/sorted
 * Review Queue list.
 */
export function getAdjacentQueueRowId(
  orderedIds: readonly string[],
  currentId: string | null,
  direction: 'next' | 'prev'
): string | null {
  if (orderedIds.length === 0) return null;
  if (!currentId) {
    return direction === 'next' ? orderedIds[0] : orderedIds[orderedIds.length - 1];
  }
  const idx = orderedIds.indexOf(currentId);
  if (idx === -1) {
    return orderedIds[0];
  }
  if (direction === 'next') {
    return orderedIds[Math.min(orderedIds.length - 1, idx + 1)];
  }
  return orderedIds[Math.max(0, idx - 1)];
}
