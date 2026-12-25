import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ComponentType } from 'react';
import {
  BarChart3,
  ClipboardList,
  FlaskConical,
  Image as ImageIcon,
  Bell,
  Keyboard,
  ListChecks,
  Lock,
  LogOut,
  Mail,
  Menu,
  QrCode,
  Radio,
  ShieldAlert,
  ShieldCheck,
  X,
} from 'lucide-react';
import { ReturnsFraudAgent } from './engine/agent';
import {
  DEFAULT_RULE_CONFIG,
  type AuditLogEntry,
  type Decision,
  type ReturnNoteCategory,
  type ReturnRequest,
  type ReturnRequestNote,
  type RuleConfig,
} from './engine/models';
import {
  BLANK_RETURN_REQUEST,
  DEMO_DATA_ENABLED,
  EXTENDED_SAMPLE_RETURNS,
  PROMPT_SAMPLE_RETURNS,
} from './engine/sampleData';
import {
  canAccessWorkspaceView,
  canPerformMutation,
  getAllowedWorkspaceViews,
  hasPermission,
  isAdminOnlyView,
  isExemptOperationalRole,
  isPlatformAdmin,
  type AuthenticatedUser,
  type RbacPermission,
  type WorkspaceViewId,
} from './engine/rbac';
import {
  getViewShortcutBinding,
  isEditableDomTarget,
  matchGlobalShortcut,
} from './engine/keyboardShortcuts';
import {
  buildDefaultClientMerchants,
  cloneRuleConfig,
  resolveRequestMerchantId,
  type FleetScaleSummary,
  type MerchantTenant,
} from './engine/tenants';
import { disableGoogleAutoSignIn } from './googleSignIn';
import {
  AuthGateView,
  buildVerificationMailtoHref,
  type EmailVerificationRedirectState,
  type PendingQrAuthRequest,
} from './components/AuthGateView';
import { ErrorBoundary } from './components/ErrorBoundary';
import { QueueView } from './components/QueueView';
import { RiskOverviewView } from './components/RiskOverviewView';
import { AuditLogsView } from './components/AuditLogsView';
import { EventHubView } from './components/EventHubView';
import { AbuseRefundView } from './components/AbuseRefundView';
import { EvaluatorView } from './components/EvaluatorView';
import { ImageStudioView } from './components/ImageStudioView';
import { RoleBadge } from './components/AccessControlView';
import { AdminPanelView } from './components/AdminPanelView';
import { ShortcutHelpModal } from './components/ShortcutHelpModal';
import { TuduLogo } from './components/TuduLogo';
import { LandingView } from './components/LandingView';
import { MfaGateView } from './components/MfaGateView';
import {
  hydrateInteractionEvents,
  resetInteractionEvents,
  setActiveAnalyticsActor,
  useInteractionAnalytics,
} from './hooks/useInteractionAnalytics';
import {
  deleteWorkspaceMany,
  listWorkspace,
  loadPermissionMatrix,
  putWorkspaceBulk,
  setWorkspaceAuthToken,
} from './workspaceApi';
import { toast, useToast } from './toast';

interface NavItem {
  id: WorkspaceViewId;
  label: string;
  section: 'Operations' | 'Workspace' | 'Administration';
  icon: ComponentType<{ size?: number; className?: string }>;
}

const NAV_ITEMS: NavItem[] = [
  { id: 'queue', label: 'Review Queue', section: 'Operations', icon: ListChecks },
  { id: 'risk_overview', label: 'Risk Overview', section: 'Operations', icon: BarChart3 },
  { id: 'abuse_refund', label: 'Abuse & Refund Intel', section: 'Operations', icon: ShieldAlert },
  { id: 'events_hub', label: 'Event Hub', section: 'Operations', icon: Radio },
  { id: 'evaluator', label: 'Live Simulator', section: 'Workspace', icon: FlaskConical },
  { id: 'audit_logs', label: 'Audit Logs', section: 'Workspace', icon: ClipboardList },
  { id: 'images', label: 'Evidence Studio', section: 'Workspace', icon: ImageIcon },
  { id: 'admin_panel', label: 'Admin Panel', section: 'Administration', icon: ShieldCheck },
];

const NAV_SECTIONS: Array<NavItem['section']> = ['Operations', 'Workspace', 'Administration'];

function computeFleetSummary(tenants: MerchantTenant[]): FleetScaleSummary {
  let activeMerchants = 0;
  let suspendedMerchants = 0;
  let combinedRpmCapacity = 0;
  let combinedBurstCapacity = 0;
  let totalRequestsInWindow = 0;
  let totalThrottledRequests = 0;
  let totalEvaluatedReturns = 0;
  let totalFlaggedExposureUsd = 0;

  for (const t of tenants) {
    if (t.status === 'active') {
      activeMerchants += 1;
      combinedRpmCapacity += t.quota.requestsPerMinute;
      combinedBurstCapacity += t.quota.burstCapacity;
    } else {
      suspendedMerchants += 1;
    }
    totalRequestsInWindow += t.metrics.requestsInWindow;
    totalThrottledRequests += t.metrics.throttledRequests;
    totalEvaluatedReturns += t.metrics.evaluatedReturns;
    totalFlaggedExposureUsd += t.metrics.flaggedExposureUsd;
  }

  return {
    totalMerchants: tenants.length,
    activeMerchants,
    suspendedMerchants,
    combinedRpmCapacity,
    combinedBurstCapacity,
    totalRequestsInWindow,
    totalThrottledRequests,
    totalEvaluatedReturns,
    totalFlaggedExposureUsd: Math.round(totalFlaggedExposureUsd * 100) / 100,
  };
}

function buildInitialAuditEntries(
  rows: Array<{ request: ReturnRequest; decision: Decision }>,
  config: RuleConfig
): AuditLogEntry[] {
  const baseTime = Date.now() - rows.length * 60_000;
  return rows.map((row, idx) => ({
    decision_id: `ws_scored_${row.request.request_id}`,
    request_id: row.request.request_id,
    origin: 'workspace',
    source: 'workspace_queue',
    endpoint: 'workspace://evaluate',
    scored_at: new Date(baseTime + idx * 60_000).toISOString(),
    latency_ms: 4 + (idx % 7),
    idempotency_key: null,
    routing_action:
      row.decision.action === 'deny'
        ? 'auto_deny_return'
        : row.decision.action === 'manual_review'
          ? 'route_fraud_review_queue'
          : 'auto_approve_refund',
    policy_thresholds: {
      manual_review: config.manualReviewThreshold,
      deny: config.denyThreshold,
    },
    decision: row.decision,
    request: row.request,
  }));
}

const SESSION_INACTIVITY_TIMEOUT_MS = 30 * 60 * 1000; // 30 minutes
const ACTIVITY_RESET_THROTTLE_MS = 1000;
const USER_ACTIVITY_EVENTS: ReadonlyArray<keyof WindowEventMap> = [
  'mousemove',
  'mousedown',
  'keydown',
  'touchstart',
  'scroll',
  'wheel',
  'pointerdown',
];

interface WorkspaceAppProps {
  authUser: AuthenticatedUser;
  authToken: string | null;
  signingOut: boolean;
  onUserUpdated: (updated: AuthenticatedUser) => void;
  onSessionUpgraded: (updated: AuthenticatedUser, upgradedToken: string) => void;
  onOpenQrCodeApproval: () => void;
  onSignOut: () => Promise<void>;
}

function WorkspaceApp({
  authUser,
  authToken,
  signingOut,
  onUserUpdated,
  onSessionUpgraded,
  onOpenQrCodeApproval,
  onSignOut,
}: WorkspaceAppProps) {
  // Give the data layer the sign-in token during render, so child screens can load their saved data.
  setWorkspaceAuthToken(authToken);
  const [activeView, setActiveView] = useState<WorkspaceViewId>('queue');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);

  const {
    trackNavigation,
    trackConfigChange,
    trackQueueAction,
    trackTenantScope,
  } = useInteractionAnalytics(authUser);

  useEffect(() => {
    setActiveAnalyticsActor(authUser);
  }, [authUser]);

  useEffect(() => {
    if (!authToken) return;
    void hydrateInteractionEvents();
    return () => resetInteractionEvents();
  }, [authToken]);

  const [config, setConfig] = useState<RuleConfig>(() => cloneRuleConfig(DEFAULT_RULE_CONFIG));
  // The queue starts with the built-in demo returns, or empty when VITE_DEMO_DATA=false.
  const startingReturns =
    DEMO_DATA_ENABLED && (isPlatformAdmin(authUser) || isExemptOperationalRole(authUser.role))
      ? EXTENDED_SAMPLE_RETURNS
      : [];
  const [requests, setRequests] = useState<ReturnRequest[]>(() => [...startingReturns]);
  const [isPromptOnly, setIsPromptOnly] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(
    () => startingReturns[0]?.request_id ?? null
  );
  const [evaluatorRequest, setEvaluatorRequest] = useState<ReturnRequest>(
    () => startingReturns[0] ?? BLANK_RETURN_REQUEST
  );

  const [manualOverrides, setManualOverrides] = useState<Record<string, 'approve' | 'deny'>>({});
  const [flagOverrides, setFlagOverrides] = useState<Record<string, boolean>>({});
  // Who made each manual decision and when (recorded by the server).
  const [overrideMeta, setOverrideMeta] = useState<Record<string, { by: string; role: string; at: string }>>({});
  const [notes, setNotes] = useState<ReturnRequestNote[]>([]);

  // Everyone who may see the queue loads it; only people allowed to change it save it back.
  const queueAdmin = canAccessWorkspaceView(authUser, 'queue');
  const queueWriter =
    isPlatformAdmin(authUser) ||
    (['queue:override_decision', 'queue:flag', 'queue:simulate_incoming', 'evaluator:add_to_queue', 'queue:remove'] as const).some(
      (perm) => hasPermission(authUser.role, perm)
    );
  // The review queue (returns added, manual decisions, flags) is saved on the server in PostgreSQL.
  const [queueLoaded, setQueueLoaded] = useState(false);
  const savedQueue = useRef<{
    returns: Record<string, string>;
    overrides: Record<string, string>;
    flags: Record<string, string>;
  }>({ returns: {}, overrides: {}, flags: {} });
  const returnAddedAt = useRef<Record<string, number>>({});

  type OverrideData = {
    action: 'approve' | 'deny';
    by?: { userId?: string; name?: string; role?: string };
    at?: string;
  };
  const metaFrom = (items: Array<{ id: string; data: OverrideData }>) => {
    const out: Record<string, { by: string; role: string; at: string }> = {};
    for (const o of items) {
      if (o.data?.by && o.data.at) {
        out[o.id] = { by: o.data.by.name || o.data.by.userId || 'unknown', role: o.data.by.role || '', at: o.data.at };
      }
    }
    return out;
  };

  useEffect(() => {
    if (!authToken || !queueAdmin) return;
    let cancelled = false;
    void Promise.all([
      listWorkspace<{ request: ReturnRequest; addedAt: number }>('queue_return'),
      listWorkspace<OverrideData>('queue_override'),
      listWorkspace<{ flagged: boolean }>('queue_flag'),
    ]).then(([returns, overrides, flags]) => {
      if (cancelled) return;
      const saved = { returns: {} as Record<string, string>, overrides: {} as Record<string, string>, flags: {} as Record<string, string> };
      const loadedReturns = returns
        .filter((r) => r.data?.request && typeof r.data.request.request_id === 'string')
        .sort((a, b) => (b.data.addedAt ?? 0) - (a.data.addedAt ?? 0));
      for (const r of loadedReturns) {
        saved.returns[r.id] = JSON.stringify(r.data);
        returnAddedAt.current[r.id] = r.data.addedAt ?? 0;
      }
      const loadedOverrides: Record<string, 'approve' | 'deny'> = {};
      for (const o of overrides) {
        if (o.data?.action === 'approve' || o.data?.action === 'deny') {
          loadedOverrides[o.id] = o.data.action;
          saved.overrides[o.id] = JSON.stringify({ action: o.data.action });
        }
      }
      setOverrideMeta(metaFrom(overrides));
      const loadedFlags: Record<string, boolean> = {};
      for (const f of flags) {
        if (typeof f.data?.flagged === 'boolean') {
          loadedFlags[f.id] = f.data.flagged;
          saved.flags[f.id] = JSON.stringify({ flagged: f.data.flagged });
        }
      }
      savedQueue.current = saved;
      if (loadedReturns.length > 0) {
        setRequests(loadedReturns.map((r) => r.data.request));
        setSelectedId(loadedReturns[0].data.request.request_id);
      }
      setManualOverrides(loadedOverrides);
      setFlagOverrides(loadedFlags);
      setQueueLoaded(true);
    });
    return () => {
      cancelled = true;
    };
  }, [authToken, queueAdmin]);

  useEffect(() => {
    if (!queueLoaded || !queueWriter) return;
    const now = Date.now();
    const present = new Set<string>();
    const returnItems: Array<{ id: string; data: object }> = [];
    requests.forEach((req, index) => {
      const id = req.request_id;
      present.add(id);
      if (returnAddedAt.current[id] === undefined) returnAddedAt.current[id] = now - index;
      const data = { request: req, addedAt: returnAddedAt.current[id] };
      if (savedQueue.current.returns[id] !== JSON.stringify(data)) returnItems.push({ id, data });
    });
    const goneReturns = Object.keys(savedQueue.current.returns).filter((id) => !present.has(id));
    const overrideItems = Object.entries(manualOverrides)
      .map(([id, action]) => ({ id, data: { action } }))
      .filter((i) => savedQueue.current.overrides[i.id] !== JSON.stringify(i.data));
    const goneOverrides = Object.keys(savedQueue.current.overrides).filter((id) => !(id in manualOverrides));
    const flagItems = Object.entries(flagOverrides)
      .map(([id, flagged]) => ({ id, data: { flagged } }))
      .filter((i) => savedQueue.current.flags[i.id] !== JSON.stringify(i.data));
    const goneFlags = Object.keys(savedQueue.current.flags).filter((id) => !(id in flagOverrides));

    const sync = async (
      kind: 'queue_return' | 'queue_override' | 'queue_flag',
      key: 'returns' | 'overrides' | 'flags',
      items: Array<{ id: string; data: object }>,
      gone: string[]
    ) => {
      if (items.length > 0) {
        const res = await putWorkspaceBulk(kind, items);
        if (res.ok) for (const i of items) savedQueue.current[key][i.id] = JSON.stringify(i.data);
      }
      if (gone.length > 0 && (await deleteWorkspaceMany(kind, gone))) {
        for (const id of gone) delete savedQueue.current[key][id];
      }
    };
    void sync('queue_return', 'returns', returnItems, goneReturns);
    void sync('queue_override', 'overrides', overrideItems, goneOverrides).then(() => {
      if (overrideItems.length > 0) {
        void listWorkspace<OverrideData>('queue_override').then((list) => setOverrideMeta(metaFrom(list)));
      }
    });
    void sync('queue_flag', 'flags', flagItems, goneFlags);
  }, [queueLoaded, queueWriter, requests, manualOverrides, flagOverrides]);

  // Decisions and flags made by other people show up here without a page refresh.
  useEffect(() => {
    if (!queueLoaded) return;
    const timer = window.setInterval(() => {
      void Promise.all([
        listWorkspace<OverrideData>('queue_override'),
        listWorkspace<{ flagged: boolean }>('queue_flag'),
      ]).then(([overrides, flags]) => {
        const nextOv: Record<string, 'approve' | 'deny'> = {};
        for (const o of overrides) {
          if (o.data?.action === 'approve' || o.data?.action === 'deny') {
            nextOv[o.id] = o.data.action;
            savedQueue.current.overrides[o.id] = JSON.stringify({ action: o.data.action });
          }
        }
        const nextFl: Record<string, boolean> = {};
        for (const f of flags) {
          if (typeof f.data?.flagged === 'boolean') {
            nextFl[f.id] = f.data.flagged;
            savedQueue.current.flags[f.id] = JSON.stringify({ flagged: f.data.flagged });
          }
        }
        // Keep this person's own changes that are not saved yet.
        setManualOverrides((prev) => {
          const merged = { ...nextOv };
          for (const [id, action] of Object.entries(prev)) {
            if (savedQueue.current.overrides[id] !== JSON.stringify({ action })) merged[id] = action;
          }
          return JSON.stringify(prev) === JSON.stringify(merged) ? prev : merged;
        });
        setFlagOverrides((prev) => {
          const merged = { ...nextFl };
          for (const [id, flagged] of Object.entries(prev)) {
            if (savedQueue.current.flags[id] !== JSON.stringify({ flagged })) merged[id] = flagged;
          }
          return JSON.stringify(prev) === JSON.stringify(merged) ? prev : merged;
        });
        setOverrideMeta(metaFrom(overrides));
      });
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [queueLoaded]);

  // VITE_DEMO_DATA=false starts with no demo shops.
  const [tenants, setTenants] = useState<MerchantTenant[]>(() =>
    DEMO_DATA_ENABLED ? buildDefaultClientMerchants() : []
  );
  const [fleet, setFleet] = useState<FleetScaleSummary>(() =>
    computeFleetSummary(DEMO_DATA_ENABLED ? buildDefaultClientMerchants() : [])
  );
  const [activeMerchantId, setActiveMerchantId] = useState<string>('all');

  const [workspaceLogs, setWorkspaceLogs] = useState<AuditLogEntry[]>(() => {
    const initialConfig = cloneRuleConfig(DEFAULT_RULE_CONFIG);
    const agent = new ReturnsFraudAgent(initialConfig);
    const initialRows = startingReturns.map((request) => ({
      request,
      decision: agent.process(request),
    }));
    return buildInitialAuditEntries(initialRows, initialConfig);
  });

  const onSignOutRef = useRef(onSignOut);
  useEffect(() => {
    onSignOutRef.current = onSignOut;
  }, [onSignOut]);

  // Session inactivity timer: automatically triggers onSignOut after 30 minutes of inactivity
  useEffect(() => {
    let inactivityTimerId: number | null = null;
    let lastActivityAt = Date.now();
    let lastScheduledAt = 0;
    let timedOut = false;

    const triggerTimeoutSignOut = () => {
      if (timedOut) return;
      timedOut = true;
      if (inactivityTimerId !== null) {
        window.clearTimeout(inactivityTimerId);
        inactivityTimerId = null;
      }
      void onSignOutRef.current();
    };

    const scheduleTimer = (delayMs: number) => {
      if (inactivityTimerId !== null) {
        window.clearTimeout(inactivityTimerId);
      }
      inactivityTimerId = window.setTimeout(() => {
        const elapsed = Date.now() - lastActivityAt;
        if (elapsed >= SESSION_INACTIVITY_TIMEOUT_MS) {
          triggerTimeoutSignOut();
        } else {
          scheduleTimer(SESSION_INACTIVITY_TIMEOUT_MS - elapsed);
        }
      }, Math.max(0, delayMs));
    };

    const handleUserActivity = () => {
      if (timedOut) return;
      const now = Date.now();
      lastActivityAt = now;
      if (now - lastScheduledAt >= ACTIVITY_RESET_THROTTLE_MS) {
        lastScheduledAt = now;
        scheduleTimer(SESSION_INACTIVITY_TIMEOUT_MS);
      }
    };

    const handleVisibilityChange = () => {
      if (timedOut || document.visibilityState !== 'visible') return;
      const elapsed = Date.now() - lastActivityAt;
      if (elapsed >= SESSION_INACTIVITY_TIMEOUT_MS) {
        triggerTimeoutSignOut();
      } else {
        scheduleTimer(SESSION_INACTIVITY_TIMEOUT_MS - elapsed);
      }
    };

    lastScheduledAt = Date.now();
    scheduleTimer(SESSION_INACTIVITY_TIMEOUT_MS);

    for (const eventName of USER_ACTIVITY_EVENTS) {
      window.addEventListener(eventName, handleUserActivity, { passive: true });
    }
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      if (inactivityTimerId !== null) {
        window.clearTimeout(inactivityTimerId);
      }
      for (const eventName of USER_ACTIVITY_EVENTS) {
        window.removeEventListener(eventName, handleUserActivity);
      }
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, []);

  const toastTimerRef = useRef<number | null>(null);
  const showFeedback = useCallback((message: string) => {
    if (/^(Read-only|Restricted|Only )/i.test(message)) toast.warning(message);
    else toast.info(message);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const isAdmin = isPlatformAdmin(authUser);

  // What this user may do comes from the permissions of their role (editable by the administrator).
  // The matrix is loaded from the server and reloaded whenever the administrator changes it.
  const [permVersion, setPermVersion] = useState(0);
  const canRef = useRef<(permission: RbacPermission) => boolean>(() => false);
  canRef.current = (permission) => canPerformMutation(authUser, permission);
  useEffect(() => {
    if (!authToken) return;
    const refresh = () => {
      void loadPermissionMatrix().then(() => setPermVersion((v) => v + 1));
    };
    refresh();
    window.addEventListener('rbac-permissions-changed', refresh);
    return () => window.removeEventListener('rbac-permissions-changed', refresh);
  }, [authToken]);
  // A merchant user sees only the returns of the shop linked to their account.
  const isShopUser = !isAdmin && !isExemptOperationalRole(authUser.role);
  const myShopId = (authUser.storeId || '').trim().toLowerCase();

  // Admin alerts: accounts waiting for approval and recent security events (locks, blocked addresses, bad invitation codes).
  const [alertCount, setAlertCount] = useState(0);
  useEffect(() => {
    if (!isAdmin || !authToken) return;
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch('/api/auth/alerts', {
          headers: { Authorization: `Bearer ${authToken}`, 'X-Requested-With': 'ReturnsFraudConsole' },
        });
        if (!res.ok) return;
        const data = (await res.json()) as { count?: number };
        if (!cancelled) setAlertCount(typeof data.count === 'number' ? data.count : 0);
      } catch {
        // Ignore: the badge simply stays as it was.
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), 60_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [isAdmin, authToken]);

  // Ensure activeView is always permitted for the user's current authority
  useEffect(() => {
    if (!canAccessWorkspaceView(authUser, activeView)) {
      const allowed = getAllowedWorkspaceViews(authUser);
      setActiveView(allowed[0] ?? 'queue');
    }
  }, [authUser, activeView]);

  // Sync tenants from backend
  const refreshTenantsFromServer = useCallback(async () => {
    try {
      const headers: Record<string, string> = {};
      if (authToken) {
        headers.Authorization = `Bearer ${authToken}`;
      }
      const res = await fetch('/api/tenants', { headers });
      if (!res.ok) return;
      const data = (await res.json()) as {
        ok?: boolean;
        tenants?: MerchantTenant[];
        fleet?: FleetScaleSummary;
      };
      if (data.ok && Array.isArray(data.tenants) && data.tenants.length > 0) {
        setTenants(data.tenants);
        setFleet(data.fleet ?? computeFleetSummary(data.tenants));
      }
    } catch {
      // Keep client-side fallback tenants
    }
  }, [authToken]);

  useEffect(() => {
    void refreshTenantsFromServer();
  }, [refreshTenantsFromServer]);

  // Load collaborative notes from the server (PostgreSQL)
  useEffect(() => {
    let cancelled = false;
    const loadNotes = async () => {
      try {
        const res = await fetch('/api/notes', {
          headers: authToken ? { Authorization: `Bearer ${authToken}` } : {},
        });
        if (!res.ok) return;
        const data = (await res.json()) as { ok?: boolean; notes?: ReturnRequestNote[] };
        if (!cancelled && data.ok && Array.isArray(data.notes)) {
          setNotes([...data.notes].sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
        }
      } catch {
        // Ignore network errors
      }
    };
    void loadNotes();
    return () => {
      cancelled = true;
    };
  }, [authUser, authToken]);

  const activeMerchant = useMemo(
    () =>
      activeMerchantId === 'all'
        ? null
        : tenants.find((t) => t.merchantId === activeMerchantId) ?? null,
    [activeMerchantId, tenants]
  );

  const effectiveConfig = useMemo(
    () => (activeMerchant ? activeMerchant.policy : config),
    [activeMerchant, config]
  );

  const isDefaultConfig = useMemo(
    () => JSON.stringify(effectiveConfig) === JSON.stringify(DEFAULT_RULE_CONFIG),
    [effectiveConfig]
  );

  const handleChangeConfig = useCallback(
    (next: RuleConfig) => {
      if (!canRef.current('rules:edit')) {
        showFeedback('Read-only mode: your role does not have permission to modify policies.');
        return;
      }
      const prevCfg = activeMerchant ? activeMerchant.policy : config;
      const changedFields: string[] = [];
      if (prevCfg.manualReviewThreshold !== next.manualReviewThreshold) {
        changedFields.push(
          `reviewThreshold ${prevCfg.manualReviewThreshold}→${next.manualReviewThreshold}`
        );
      }
      if (prevCfg.denyThreshold !== next.denyThreshold) {
        changedFields.push(`denyThreshold ${prevCfg.denyThreshold}→${next.denyThreshold}`);
      }
      if (prevCfg.highValueThreshold !== next.highValueThreshold) {
        changedFields.push(
          `highValue $${prevCfg.highValueThreshold}→$${next.highValueThreshold}`
        );
      }
      if (prevCfg.serialSwapMinPrice !== next.serialSwapMinPrice) {
        changedFields.push(
          `serialSwapMin $${prevCfg.serialSwapMinPrice}→$${next.serialSwapMinPrice}`
        );
      }
      if (JSON.stringify(prevCfg.weights) !== JSON.stringify(next.weights)) {
        changedFields.push('signal weights updated');
      }
      if (
        JSON.stringify(prevCfg.automatedMitigations) !==
        JSON.stringify(next.automatedMitigations)
      ) {
        changedFields.push(
          `mitigations (${next.automatedMitigations.filter((m) => m.enabled).length} active)`
        );
      }
      if (
        JSON.stringify(prevCfg.returnAbuseAutomation) !==
        JSON.stringify(next.returnAbuseAutomation)
      ) {
        changedFields.push(
          `abuseAutomation=${next.returnAbuseAutomation.enabled ? 'ON' : 'OFF'}`
        );
      }

      if (activeMerchant) {
        setTenants((prev) =>
          prev.map((t) =>
            t.merchantId === activeMerchant.merchantId
              ? { ...t, policy: cloneRuleConfig(next), updatedAt: new Date().toISOString() }
              : t
          )
        );
      } else {
        setConfig(next);
      }

      if (changedFields.length > 0) {
        trackConfigChange({
          setting: 'scoring_policy_updated',
          summary: `Updated policy: ${changedFields.join(', ')}`,
          view: activeView,
          scope: activeMerchant ? activeMerchant.name : 'Global Policy',
        });
      }
    },
    [activeMerchant, activeView, config, isAdmin, showFeedback, trackConfigChange]
  );

  // Puts the rules saved on the server into the screen (no permission check, nothing is saved).
  const handleLoadSavedPolicy = useCallback(
    (next: RuleConfig) => {
      if (activeMerchant) {
        setTenants((prev) =>
          prev.map((t) => (t.merchantId === activeMerchant.merchantId ? { ...t, policy: cloneRuleConfig(next) } : t))
        );
      } else {
        setConfig(cloneRuleConfig(next));
      }
    },
    [activeMerchant]
  );

  const handleResetConfig = useCallback(() => {
    if (!canRef.current('rules:edit')) {
      showFeedback('Read-only mode: your role does not have permission to reset policies.');
      return;
    }
    handleChangeConfig(cloneRuleConfig(DEFAULT_RULE_CONFIG));
    trackConfigChange({
      setting: 'scoring_policy_reset',
      summary: 'Reset scoring policy to default thresholds and weights',
      view: activeView,
      scope: activeMerchant ? activeMerchant.name : 'Global Policy',
    });
  }, [activeMerchant, activeView, handleChangeConfig, isAdmin, showFeedback, trackConfigChange]);

  // The Review Queue shows the decision the server saved for each return. Only a return the server has not
  // scored yet is worked out in the browser (as a preview with the current rules).
  const [savedDecisions, setSavedDecisions] = useState<Record<string, Decision>>({});
  const requestIdsKey = useMemo(() => requests.map((r) => r.request_id).sort().join(','), [requests]);
  useEffect(() => {
    if (!authToken || !requestIdsKey) return;
    let cancelled = false;
    const ids = requestIdsKey.split(',').filter((id) => /^[a-zA-Z0-9._-]{1,128}$/.test(id));
    void (async () => {
      const found: Record<string, Decision> = {};
      for (let i = 0; i < ids.length; i += 200) {
        const chunk = ids.slice(i, i + 200);
        try {
          const resp = await fetch('/api/console/try', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Requested-With': 'ReturnsFraudConsole',
              Authorization: `Bearer ${authToken}`,
            },
            body: JSON.stringify({
              method: 'GET',
              path: `/api/v1/decisions?limit=250&request_ids=${encodeURIComponent(chunk.join(','))}`,
              sourceHeader: 'review-queue',
            }),
          });
          if (!resp.ok) continue;
          const json = (await resp.json()) as {
            decisions?: Array<{ request_id: string; merchant_id?: string | null; decision: Decision; request?: ReturnRequest }>;
          };
          // Newest first: keep the first (latest) saved decision per shop + return.
          for (const rec of json.decisions ?? []) {
            const key = `${resolveRequestMerchantId({ merchant_id: rec.merchant_id ?? rec.request?.merchant_id })}|${rec.request_id}`;
            if (!found[key]) found[key] = rec.decision;
          }
        } catch {
          // keep the browser preview for these
        }
      }
      if (!cancelled) setSavedDecisions(found);
    })();
    return () => {
      cancelled = true;
    };
  }, [authToken, requestIdsKey]);

  const allEvaluatedRows = useMemo(() => {
    const agentByMerchant = new Map<string, ReturnsFraudAgent>();
    for (const tenant of tenants) {
      agentByMerchant.set(tenant.merchantId, new ReturnsFraudAgent(tenant.policy));
    }
    const defaultAgent = new ReturnsFraudAgent(config);
    return requests.map((request) => {
      const mId = resolveRequestMerchantId(request);
      const agent =
        activeMerchantId === 'all'
          ? defaultAgent
          : agentByMerchant.get(mId) ?? defaultAgent;
      const saved = savedDecisions[`${mId}|${request.request_id}`];
      return {
        request,
        decision: saved ?? agent.process(request),
      };
    });
  }, [requests, tenants, config, activeMerchantId, savedDecisions]);

  const scopedRows = useMemo(() => {
    // A merchant user never sees another shop's returns. No shop assigned = nothing.
    const visible = isShopUser
      ? allEvaluatedRows.filter(
          (row) => Boolean(myShopId) && (row.request.merchant_id ?? '').trim().toLowerCase() === myShopId
        )
      : allEvaluatedRows;
    if (activeMerchantId === 'all') return visible;
    return visible.filter((row) => resolveRequestMerchantId(row.request) === activeMerchantId);
  }, [allEvaluatedRows, activeMerchantId, isShopUser, myShopId]);

  const appendAuditEntry = useCallback(
    (request: ReturnRequest, decision: Decision, source: string, routingOverride?: string) => {
      // QUEUE-05: a return gets one scoring entry; overrides get one entry per action. Repeats are ignored.
      const entryKey = source.startsWith('manual_override_')
        ? `ws_${source}_${request.request_id}`
        : `ws_scored_${request.request_id}`;
      const entry: AuditLogEntry = {
        decision_id: entryKey,
        request_id: request.request_id,
        origin: 'workspace',
        source,
        endpoint: `workspace://${source}`,
        scored_at: new Date().toISOString(),
        latency_ms: 3,
        idempotency_key: null,
        routing_action:
          routingOverride ??
          (decision.action === 'deny'
            ? 'auto_deny_return'
            : decision.action === 'manual_review'
              ? 'route_fraud_review_queue'
              : 'auto_approve_refund'),
        policy_thresholds: {
          manual_review: effectiveConfig.manualReviewThreshold,
          deny: effectiveConfig.denyThreshold,
        },
        decision,
        request,
      };
      setWorkspaceLogs((prev) =>
        prev.some((e) => e.decision_id === entryKey) ? prev : [entry, ...prev].slice(0, 1000)
      );
    },
    [effectiveConfig.denyThreshold, effectiveConfig.manualReviewThreshold]
  );

  const handleBulkDecision = useCallback(
    (requestIds: string[], action: 'approve' | 'deny') => {
      if (!canRef.current('queue:override_decision')) {
        showFeedback('Read-only mode: your role does not have permission to override decisions.');
        return;
      }
      if (requestIds.length === 0) return;
      setManualOverrides((prev) => {
        const next = { ...prev };
        for (const id of requestIds) {
          next[id] = action;
        }
        return next;
      });
      for (const id of requestIds) {
        const match = allEvaluatedRows.find((r) => r.request.request_id === id);
        if (match) {
          appendAuditEntry(
            match.request,
            { ...match.decision, action },
            `manual_override_${action}`,
            `analyst_override_${action}`
          );
        }
      }
      trackQueueAction({
        action: `bulk_override_${action}`,
        label: `Manually marked ${requestIds.length} return${requestIds.length === 1 ? '' : 's'} as ${action}`,
        count: requestIds.length,
      });
    },
    [allEvaluatedRows, appendAuditEntry, isAdmin, showFeedback, trackQueueAction]
  );

  const handleBulkFlag = useCallback(
    (requestIds: string[], flagged: boolean) => {
      if (!canRef.current('queue:flag')) {
        showFeedback('Read-only mode: your role does not have permission to flag returns.');
        return;
      }
      if (requestIds.length === 0) return;
      setFlagOverrides((prev) => {
        const next = { ...prev };
        for (const id of requestIds) {
          next[id] = flagged;
        }
        return next;
      });
      trackQueueAction({
        action: flagged ? 'flag_returns' : 'clear_flags',
        label: `${flagged ? 'Flagged' : 'Cleared flags on'} ${requestIds.length} return${requestIds.length === 1 ? '' : 's'}`,
        count: requestIds.length,
      });
    },
    [isAdmin, showFeedback, trackQueueAction]
  );

  const handleFlagAllSuspicious = useCallback(() => {
    if (!canRef.current('queue:flag')) {
      showFeedback('Read-only mode: your role does not have permission to flag returns.');
      return 0;
    }
    const toFlag: string[] = [];
    for (const row of scopedRows) {
      if (row.decision.flagged && flagOverrides[row.request.request_id] !== true) {
        toFlag.push(row.request.request_id);
      }
    }
    if (toFlag.length > 0) {
      setFlagOverrides((prev) => {
        const next = { ...prev };
        for (const id of toFlag) {
          next[id] = true;
        }
        return next;
      });
    }
    return toFlag.length;
  }, [flagOverrides, isAdmin, scopedRows, showFeedback]);

  const handleClearOverrides = useCallback(
    (requestIds: string[]) => {
      if (!canRef.current('queue:override_decision')) {
        showFeedback('Read-only mode: your role does not have permission to clear overrides.');
        return;
      }
      if (requestIds.length === 0) return;
      setManualOverrides((prev) => {
        const next = { ...prev };
        for (const id of requestIds) {
          delete next[id];
        }
        return next;
      });
      setFlagOverrides((prev) => {
        const next = { ...prev };
        for (const id of requestIds) {
          delete next[id];
        }
        return next;
      });
      toast.success(`Reverted ${requestIds.length} decision${requestIds.length === 1 ? '' : 's'}`);
    },
    [isAdmin, showFeedback]
  );

  const handleIngestIncomingRequests = useCallback(
    (incoming: ReturnRequest[], sourceLabel = 'live_ingest') => {
      if (!canRef.current('queue:simulate_incoming')) {
        showFeedback('Read-only mode: your role does not have permission to ingest returns.');
        return [];
      }
      if (incoming.length === 0) return [];
      const agent = new ReturnsFraudAgent(effectiveConfig);
      const added: ReturnRequest[] = [];
      setRequests((prev) => {
        const byId = new Map(prev.map((r) => [r.request_id, r]));
        for (const req of incoming) {
          byId.set(req.request_id, req);
          added.push(req);
        }
        return [...incoming, ...prev.filter((p) => !incoming.some((i) => i.request_id === p.request_id))];
      });
      for (const req of incoming) {
        appendAuditEntry(req, agent.process(req), sourceLabel);
      }
      setSelectedId(incoming[0].request_id);
      return added;
    },
    [appendAuditEntry, effectiveConfig, isAdmin, showFeedback]
  );

  const handlePushToQueue = useCallback(
    (request: ReturnRequest) => {
      if (!canRef.current('evaluator:add_to_queue')) {
        showFeedback('Read-only mode: your role does not have permission to modify the queue.');
        return;
      }
      handleIngestIncomingRequests([request], 'simulator_push');
      if (canAccessWorkspaceView(authUser, 'queue')) {
        setActiveView('queue');
      }
    },
    [authUser, handleIngestIncomingRequests, isAdmin, showFeedback]
  );

  const handleRemoveRequest = useCallback(
    (id: string) => {
      if (!canRef.current('queue:remove')) {
        showFeedback('Read-only mode: your role does not have permission to remove returns.');
        return;
      }
      setRequests((prev) => prev.filter((r) => r.request_id !== id));
      setSelectedId((prev) => (prev === id ? null : prev));
      toast.success('Return removed from the queue');
    },
    [isAdmin, showFeedback]
  );

  const handleSimulateRequest = useCallback(
    (req: ReturnRequest) => {
      setEvaluatorRequest(req);
      if (canAccessWorkspaceView(authUser, 'evaluator')) {
        setActiveView('evaluator');
      }
    },
    [authUser]
  );

  const handleInspectInQueue = useCallback(
    (requestIdOrRequest: string | ReturnRequest) => {
      const requestId =
        typeof requestIdOrRequest === 'string'
          ? requestIdOrRequest
          : requestIdOrRequest.request_id;
      if (typeof requestIdOrRequest !== 'string' && canRef.current('evaluator:add_to_queue')) {
        setRequests((prev) =>
          prev.some((r) => r.request_id === requestId) ? prev : [requestIdOrRequest, ...prev]
        );
      }
      setSelectedId(requestId);
      if (canAccessWorkspaceView(authUser, 'queue')) {
        setActiveView('queue');
      }
    },
    [authUser, isAdmin]
  );

  const handleLoadPromptSamplesOnly = useCallback(() => {
    if (!canRef.current('queue:remove')) {
      showFeedback('Read-only mode: your role does not have permission to change queue datasets.');
      return;
    }
    setRequests([...PROMPT_SAMPLE_RETURNS]);
    setIsPromptOnly(true);
    setSelectedId(PROMPT_SAMPLE_RETURNS[0]?.request_id ?? null);
    toast.success('Loaded the sample returns');
  }, [isAdmin, showFeedback]);

  const handleResetExtendedSamples = useCallback(() => {
    if (!canRef.current('queue:remove')) {
      showFeedback('Read-only mode: your role does not have permission to reset queue datasets.');
      return;
    }
    setRequests([...startingReturns]);
    setIsPromptOnly(false);
    setManualOverrides({});
    setFlagOverrides({});
    setSelectedId(startingReturns[0]?.request_id ?? null);
    toast.success('Queue reset to the full sample set');
  }, [isAdmin, showFeedback]);

  const handleImportBatchToQueue = useCallback(
    (imported: ReturnRequest[], replace: boolean, alreadyAudited = false) => {
      if (!canRef.current('batch:execute')) {
        showFeedback('Read-only mode: your role does not have permission to import batch data.');
        return;
      }
      const agent = new ReturnsFraudAgent(effectiveConfig);
      if (replace) {
        setRequests(imported);
        setIsPromptOnly(false);
      } else {
        setRequests((prev) => [
          ...imported,
          ...prev.filter((p) => !imported.some((i) => i.request_id === p.request_id)),
        ]);
      }
      // The server already saved an audit entry for every return it scored; only add our own if it did not.
      if (!alreadyAudited) {
        for (const req of imported) {
          appendAuditEntry(req, agent.process(req), 'batch_cli_import');
        }
      }
      if (imported[0]) {
        setSelectedId(imported[0].request_id);
      }
      if (canAccessWorkspaceView(authUser, 'queue')) {
        setActiveView('queue');
      }
    },
    [appendAuditEntry, authUser, effectiveConfig, isAdmin, showFeedback]
  );

  const handleAddNote = useCallback(
    async (params: {
      requestId: string;
      content: string;
      category: ReturnNoteCategory;
    }): Promise<{ ok: true; note: ReturnRequestNote } | { ok: false; error: string }> => {
      if (!canRef.current('queue:add_note')) {
        return {
          ok: false,
          error: 'Read-only mode: your role does not have permission to add notes.',
        };
      }

      try {
        const res = await fetch('/api/notes', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'ReturnsFraudConsole',
            ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
          },
          body: JSON.stringify(params),
        });
        const data = (await res.json()) as {
          ok?: boolean;
          note?: ReturnRequestNote;
          error?: string;
        };
        if (!res.ok || !data.ok || !data.note) {
          return { ok: false, error: data.error ?? 'Failed to add note.' };
        }
        setNotes((prev) => [data.note!, ...prev]);
        return { ok: true, note: data.note };
      } catch {
        return { ok: false, error: 'Network error while saving note.' };
      }
    },
    [authToken, authUser, isAdmin]
  );

  const navigateToView = useCallback(
    (
      view: WorkspaceViewId,
      feedbackLabel?: string,
      via: 'sidebar' | 'shortcut' | 'redirect' = 'sidebar'
    ) => {
      const targetView: WorkspaceViewId = isAdminOnlyView(view) ? 'admin_panel' : view;
      if (!canAccessWorkspaceView(authUser, targetView)) {
        showFeedback('Restricted: Only the Platform Administrator can access the Admin Panel.');
        return;
      }
      const navItem = NAV_ITEMS.find((n) => n.id === targetView);
      if (targetView !== activeView) {
        trackNavigation({
          fromView: activeView,
          toView: targetView,
          via,
          toLabel: navItem?.label,
        });
      }
      setActiveView(targetView);
      setMobileNavOpen(false);
      if (feedbackLabel) {
        showFeedback(feedbackLabel);
      }
    },
    [activeView, authUser, showFeedback, trackNavigation]
  );

  // Global keyboard shortcuts (Ctrl+1..9, Alt+1..9, ?, Ctrl+/, Esc)
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const action = matchGlobalShortcut(
        {
          key: event.key,
          code: event.code,
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
          altKey: event.altKey,
          shiftKey: event.shiftKey,
          repeat: event.repeat,
          isComposing: event.isComposing,
        },
        {
          activeView,
          isEditableTarget: isEditableDomTarget(event.target),
          isHelpModalOpen: helpOpen,
        }
      );

      if (!action) return;

      if (action.type === 'toggle_help') {
        event.preventDefault();
        setHelpOpen((prev) => !prev);
      } else if (action.type === 'close_help') {
        event.preventDefault();
        setHelpOpen(false);
      } else if (action.type === 'switch_view') {
        event.preventDefault();
        const navItem = NAV_ITEMS.find((n) => n.id === action.view);
        navigateToView(
          action.view,
          navItem ? `${action.shortcutLabel} → ${navItem.label}` : undefined,
          'shortcut'
        );
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeView, helpOpen, navigateToView]);

  const visibleNavItems = useMemo(
    () => NAV_ITEMS.filter((item) => canAccessWorkspaceView(authUser, item.id)),
    [authUser]
  );

  const activeNavMeta = NAV_ITEMS.find((n) => n.id === activeView) ?? NAV_ITEMS[0];

  const queuePermissions = useMemo(
    () => ({
      canOverrideDecisions: canPerformMutation(authUser, 'queue:override_decision'),
      canFlag: canPerformMutation(authUser, 'queue:flag'),
      canRemove: canPerformMutation(authUser, 'queue:remove'),
      canAddNote: canPerformMutation(authUser, 'queue:add_note'),
      canExportCsv: isAdmin || hasPermission(authUser.role, 'queue:export_csv'),
      canSimulateIncoming: canPerformMutation(authUser, 'queue:simulate_incoming'),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [authUser, isAdmin, permVersion]
  );

  const sidebarContent = (
    <div className="flex flex-col h-full bg-neutral-950 border-r border-neutral-800">
      <div className="px-4 py-4 border-b border-neutral-800 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <TuduLogo size="sm" showWordmark={false} />
          <div className="min-w-0">
            <div className="text-xs font-semibold tracking-tight text-white truncate">
              Tudu
            </div>
            <div className="text-[10px] font-mono text-neutral-500 truncate">
              RETURNS FRAUD AGENT
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setMobileNavOpen(false)}
          aria-label="Close navigation"
          className="lg:hidden p-1 text-neutral-400 hover:text-white cursor-pointer"
        >
          <X size={16} />
        </button>
      </div>

      {/* Merchant scope selector */}
      <div className="px-3 py-3 border-b border-neutral-800">
        <label
          htmlFor="merchant-scope-select"
          className="block text-[10px] font-mono uppercase tracking-wider text-neutral-500 mb-1.5"
        >
          Merchant Scope
        </label>
        <select
          id="merchant-scope-select"
          value={activeMerchantId}
          onChange={(e) => {
            const nextId = e.target.value;
            setActiveMerchantId(nextId);
            const matched = tenants.find((t) => t.merchantId === nextId);
            trackTenantScope({
              merchantId: nextId,
              merchantLabel: matched ? matched.name : 'All Merchants',
              view: activeView,
            });
          }}
          className="w-full h-8 px-2 text-xs bg-black border border-neutral-800 rounded-md text-neutral-200 focus:border-neutral-500 focus:outline-none"
        >
          <option value="all">All Merchants ({tenants.length})</option>
          {tenants.map((t) => (
            <option key={t.merchantId} value={t.merchantId}>
              {t.name}
            </option>
          ))}
          <option value="unassigned">Unassigned (no shop)</option>
        </select>
      </div>

      {/* Navigation sections */}
      <nav className="flex-1 overflow-y-auto px-2.5 py-3 space-y-4" aria-label="Workspace">
        {NAV_SECTIONS.map((section) => {
          const items = visibleNavItems.filter((i) => i.section === section);
          if (items.length === 0) return null;
          return (
            <div key={section}>
              <div className="px-2 mb-1.5 text-[10px] font-mono uppercase tracking-wider text-neutral-500">
                {section}
              </div>
              <div className="space-y-0.5">
                {items.map((item) => {
                  const Icon = item.icon;
                  const isActive = activeView === item.id;
                  const binding = getViewShortcutBinding(item.id);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => navigateToView(item.id)}
                      className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 text-xs rounded-md transition-colors cursor-pointer ${
                        isActive
                          ? 'bg-white text-black font-semibold'
                          : 'text-neutral-400 hover:text-white hover:bg-neutral-900'
                      }`}
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <Icon size={14} className="shrink-0" />
                        <span className="truncate">{item.label}</span>
                      </span>
                      {binding && (
                        <kbd
                          className={`text-[10px] font-mono px-1 rounded-sm shrink-0 ${
                            isActive
                              ? 'bg-black/10 text-black/70'
                              : 'text-neutral-600'
                          }`}
                        >
                          {binding.compactKeys}
                        </kbd>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </nav>

      {/* Signed-in person, role, and Sign Out. Alerts live in the top bar. */}
      <div className="p-3 border-t border-neutral-800 space-y-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div
            aria-hidden="true"
            className="w-8 h-8 shrink-0 rounded-full bg-pink-500/15 border border-pink-500/30 text-pink-300 text-[11px] font-semibold flex items-center justify-center uppercase"
          >
            {(authUser.displayName || authUser.userId)
              .split(/\s+/)
              .filter(Boolean)
              .slice(0, 2)
              .map((part) => part[0])
              .join('')}
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-xs font-medium text-white truncate" title={authUser.displayName}>
              {authUser.displayName}
            </div>
            <div
              className="text-[11px] font-mono text-neutral-500 truncate"
              title={authUser.email ?? authUser.userId}
            >
              {authUser.email ?? authUser.userId}
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <RoleBadge role={authUser.role} />
          {isAdmin && (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] font-medium text-pink-300 bg-pink-500/10 border border-pink-500/30 rounded-md">
              <ShieldCheck size={10} aria-hidden="true" />
              Admin
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void onSignOut()}
            disabled={signingOut}
            className="flex-1 h-8 inline-flex items-center justify-center gap-1.5 text-xs font-medium text-neutral-200 bg-black border border-neutral-800 rounded-md hover:border-neutral-600 hover:text-white disabled:opacity-50 cursor-pointer transition-colors"
          >
            <LogOut size={13} aria-hidden="true" />
            <span>{signingOut ? 'Signing Out...' : 'Sign Out'}</span>
          </button>
          <button
            type="button"
            onClick={onOpenQrCodeApproval}
            title="Approve QR sign-in code"
            aria-label="Approve QR sign-in code"
            className="w-8 h-8 shrink-0 inline-flex items-center justify-center text-neutral-400 hover:text-white bg-black border border-neutral-800 rounded-md hover:border-neutral-600 cursor-pointer transition-colors"
          >
            <QrCode size={13} />
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-black text-neutral-100 flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:block w-60 shrink-0 sticky top-0 h-screen">
        {sidebarContent}
      </aside>

      {/* Mobile Drawer Sidebar */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-black/75"
            onClick={() => setMobileNavOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative z-10 w-64 max-w-[82vw] h-full">
            {sidebarContent}
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="sticky top-0 z-30 h-12 px-4 lg:px-6 bg-black/90 backdrop-blur-sm border-b border-neutral-800 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open navigation"
              className="lg:hidden p-1.5 text-neutral-400 hover:text-white border border-neutral-800 rounded-md cursor-pointer"
            >
              <Menu size={16} />
            </button>
            <TuduLogo size="sm" showWordmark={false} className="lg:hidden" />
            <h1 className="text-sm font-semibold text-white truncate">
              {activeNavMeta.label}
            </h1>
            {activeMerchant && (
              <span className="hidden sm:inline-flex items-center px-2 py-0.5 text-[11px] font-mono text-neutral-300 bg-neutral-950 border border-neutral-800 rounded-md truncate">
                {activeMerchant.name}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {isAdmin && (
              <button
                type="button"
                onClick={() => navigateToView('admin_panel')}
                title={alertCount > 0 ? `${alertCount} item(s) need your attention` : 'No new alerts'}
                aria-label={`Admin alerts: ${alertCount}`}
                className="relative h-7 w-7 inline-flex items-center justify-center text-neutral-400 hover:text-white bg-neutral-950 border border-neutral-800 rounded-md hover:border-neutral-600 cursor-pointer transition-colors"
              >
                <Bell size={13} />
                {alertCount > 0 && (
                  <span className="absolute -top-1.5 -right-1.5 min-w-[16px] h-4 px-1 text-[9px] font-semibold leading-4 text-white bg-pink-600 rounded-full text-center">
                    {alertCount > 9 ? '9+' : alertCount}
                  </span>
                )}
              </button>
            )}
            {isAdmin ? (
              activeView !== 'admin_panel' && (
                <button
                  type="button"
                  onClick={() => navigateToView('admin_panel')}
                  className="hidden sm:inline-flex items-center gap-1.5 h-7 px-2.5 text-xs font-medium text-white bg-neutral-950 border border-neutral-700 rounded-md hover:border-pink-500/70 hover:text-white cursor-pointer transition-colors"
                >
                  <ShieldCheck size={12} className="text-pink-500" aria-hidden="true" />
                  <span>Admin Panel</span>
                </button>
              )
            ) : (
              <span className="hidden md:inline-flex items-center gap-1.5 text-[11px] font-mono text-neutral-400 pr-1">
                <Lock size={11} className="text-neutral-500" aria-hidden="true" />
                <span>Read-Only · Admin Only for Changes</span>
              </span>
            )}
            <button
              type="button"
              onClick={() => setHelpOpen(true)}
              className="hidden sm:inline-flex items-center gap-1.5 h-7 px-2 text-[11px] font-mono text-neutral-400 hover:text-white bg-neutral-950 border border-neutral-800 rounded-md hover:border-neutral-600 cursor-pointer transition-colors"
            >
              <Keyboard size={12} />
              <span>Shortcuts</span>
              <kbd className="text-[10px] text-neutral-500">?</kbd>
            </button>
            <button
              type="button"
              onClick={() => void onSignOut()}
              disabled={signingOut}
              className="h-7 px-2.5 inline-flex items-center gap-1.5 text-xs font-medium text-neutral-200 bg-neutral-950 border border-neutral-800 rounded-md hover:border-neutral-600 hover:text-white disabled:opacity-50 cursor-pointer transition-colors"
            >
              <LogOut size={12} aria-hidden="true" />
              <span className="hidden sm:inline">{signingOut ? 'Signing Out...' : 'Sign Out'}</span>
            </button>
          </div>
        </header>

        <main className="flex-1 p-4 lg:p-6 max-w-[1600px] w-full mx-auto">
          {activeView === 'queue' && (
            <QueueView
              rows={scopedRows}
              config={effectiveConfig}
              selectedId={selectedId}
              manualOverrides={manualOverrides}
              overrideMeta={overrideMeta}
              flagOverrides={flagOverrides}
              onSelectId={setSelectedId}
              onBulkDecision={handleBulkDecision}
              onBulkFlag={handleBulkFlag}
              onFlagAllSuspicious={handleFlagAllSuspicious}
              onClearOverrides={handleClearOverrides}
              onSimulateRequest={handleSimulateRequest}
              onRemoveRequest={handleRemoveRequest}
              onIngestIncomingRequests={handleIngestIncomingRequests}
              onLoadPromptSamplesOnly={handleLoadPromptSamplesOnly}
              onResetExtendedSamples={handleResetExtendedSamples}
              onOpenEvaluator={() => navigateToView('evaluator')}
              isPromptOnly={isPromptOnly}
              authToken={authToken}
              notes={notes}
              onAddNote={handleAddNote}
              currentUserUid={authUser.uid}
              onNoteUpdated={(note) => setNotes((prev) => prev.map((n) => (n.noteId === note.noteId ? note : n)))}
              onNoteDeleted={(noteId) => setNotes((prev) => prev.filter((n) => n.noteId !== noteId))}
              shortcutsDisabled={helpOpen}
              onShortcutFeedback={showFeedback}
              permissions={queuePermissions}
            />
          )}

          {activeView === 'risk_overview' && (
            <RiskOverviewView
              rows={scopedRows}
              config={effectiveConfig}
              userRole={authUser.role}
              scopeLabel={activeMerchant ? activeMerchant.name : 'All Merchants'}
              onInspectInQueue={handleInspectInQueue}
              onBackToQueue={() => navigateToView('queue')}
            />
          )}

          {activeView === 'audit_logs' && (
            <AuditLogsView
              key={activeMerchantId}
              merchantScope={activeMerchantId}
              workspaceLogs={workspaceLogs}
              config={effectiveConfig}
              canExportCsv={hasPermission(authUser.role, 'audit_logs:export_csv')}
              canClearLogs={false}
              onSimulateRequest={handleSimulateRequest}
              onInspectInQueue={handleInspectInQueue}
              onOpenEvaluator={() => navigateToView('evaluator')}
              onClearWorkspaceLogs={() => {
                showFeedback('The audit history cannot be cleared.');
                return;
                // eslint-disable-next-line no-unreachable
                setWorkspaceLogs([]);
              }}
            />
          )}

          {activeView === 'events_hub' && (
            <EventHubView
              config={effectiveConfig}
              processedRows={scopedRows}
              onPushToQueue={handlePushToQueue}
              onInspectInQueue={handleInspectInQueue}
            />
          )}

          {activeView === 'abuse_refund' && (
            <AbuseRefundView
              rows={scopedRows}
              config={effectiveConfig}
              onChangeConfig={handleChangeConfig}
              onInspectInQueue={handleInspectInQueue}
              onSimulateRequest={handleSimulateRequest}
              onInjectScenario={handlePushToQueue}
            />
          )}

          {activeView === 'evaluator' && (
            <EvaluatorView
              initialRequest={evaluatorRequest}
              config={effectiveConfig}
              onAddToQueue={handlePushToQueue}
            />
          )}

          {activeView === 'images' && (
            <ImageStudioView authToken={authToken} readOnly={!canPerformMutation(authUser, 'images:use')} />
          )}

          {activeView === 'admin_panel' && (
            <AdminPanelView
              currentUser={authUser}
              authToken={authToken}
              config={effectiveConfig}
              isDefaultConfig={isDefaultConfig}
              scopedRows={scopedRows}
              allRows={allEvaluatedRows}
              tenants={tenants}
              fleet={fleet}
              activeMerchantId={activeMerchantId}
              onUserUpdated={onUserUpdated}
              onSessionUpgraded={onSessionUpgraded}
              onSignOut={() => void onSignOut()}
              onChangeConfig={handleChangeConfig}
              onResetConfig={handleResetConfig}
              onLoadSavedPolicy={handleLoadSavedPolicy}
              onSelectActiveMerchant={(merchantId) => {
                setActiveMerchantId(merchantId);
                showFeedback(
                  merchantId === 'all' ? 'Scoped to All Merchants' : `Scoped to ${merchantId}`
                );
              }}
              onTenantsUpdated={(nextTenants, nextFleet) => {
                if (!canRef.current('tenants:manage')) return;
                setTenants(nextTenants);
                setFleet(nextFleet ?? computeFleetSummary(nextTenants));
              }}
              onRefreshTenantsFromServer={refreshTenantsFromServer}
              onPushToQueue={handlePushToQueue}
              onInspectInQueue={handleInspectInQueue}
              onImportBatchToQueue={handleImportBatchToQueue}
            />
          )}
        </main>
      </div>

      {/* Shortcut Help Modal */}
      <ShortcutHelpModal
        open={helpOpen}
        currentUser={authUser}
        activeView={activeView}
        onClose={() => setHelpOpen(false)}
        onNavigateView={(view) => {
          setHelpOpen(false);
          navigateToView(view);
        }}
      />

    </div>
  );
}

// Held in memory only (nothing is stored in the browser).
let pendingQrMemory: PendingQrAuthRequest | null = null;

function readPendingQrRequestFromUrl(): PendingQrAuthRequest | null {
  if (typeof window === 'undefined') return null;
  try {
    const params = new URLSearchParams(window.location.search);
    const sessionId = (params.get('qr_auth') ?? '').trim();
    const confirmCode = (params.get('qr_code') ?? '').trim().toUpperCase();
    if (/^[a-zA-Z0-9_-]{12,64}$/.test(sessionId) && /^[A-Z0-9]{6}$/.test(confirmCode)) {
      const parsed = { sessionId, confirmCode };
      pendingQrMemory = parsed;
      return parsed;
    }
    if (pendingQrMemory) return pendingQrMemory;
  } catch {
    // Ignore malformed query string or storage errors
  }
  return null;
}

function clearQrParamsFromUrl(): void {
  if (typeof window === 'undefined') return;
  pendingQrMemory = null;
  try {
    const url = new URL(window.location.href);
    if (url.searchParams.has('qr_auth') || url.searchParams.has('qr_code')) {
      url.searchParams.delete('qr_auth');
      url.searchParams.delete('qr_code');
      window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
    }
  } catch {
    // Ignore history API errors
  }
}

/** sessionStorage key for this tab's sign-in token. */
const TAB_SESSION_KEY = 'tudu.session';

function AuthGatedApp() {
  const [authReady, setAuthReady] = useState(false);
  const [authUser, setAuthUser] = useState<AuthenticatedUser | null>(null);
  const [authToken, setAuthToken] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  // The sign-in page comes first; its logo opens the public home page.
  const [showLanding, setShowLanding] = useState(false);
  const [pendingQrRequest, setPendingQrRequest] = useState<PendingQrAuthRequest | null>(() =>
    readPendingQrRequestFromUrl()
  );
  const [qrDecisionSubmitting, setQrDecisionSubmitting] = useState(false);
  const [qrDecisionStatus, setQrDecisionStatus] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);
  useToast(qrDecisionStatus?.message, qrDecisionStatus?.type === 'error' ? 'error' : 'success');
  const [manualQrModalOpen, setManualQrModalOpen] = useState(false);
  const [manualQrCode, setManualQrCode] = useState('');
  const [manualQrSubmitting, setManualQrSubmitting] = useState(false);
  const [manualQrStatus, setManualQrStatus] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);
  useToast(manualQrStatus?.message, manualQrStatus?.type === 'error' ? 'error' : 'success');

  const [initialVerificationRedirect, setInitialVerificationRedirect] =
    useState<EmailVerificationRedirectState | null>(null);

  const qrSessionActiveRef = useRef(false);

  // The sign-in is kept for this browser tab only (sessionStorage), so a reload keeps the person
  // signed in, with 2FA done. Closing the tab signs them out. The server checks the token again here.
  useEffect(() => {
    let cancelled = false;
    let saved: string | null = null;
    try {
      saved = window.sessionStorage.getItem(TAB_SESSION_KEY);
    } catch {
      saved = null;
    }
    if (!saved) {
      setAuthReady(true);
      return;
    }
    fetch('/api/auth/me', {
      headers: { Authorization: `Bearer ${saved}`, 'X-Requested-With': 'ReturnsFraudConsole' },
    })
      .then(async (resp) => {
        const data = (await resp.json().catch(() => ({}))) as {
          ok?: boolean;
          user?: AuthenticatedUser;
          mfa_required?: boolean;
          mfa_verified?: boolean;
        };
        if (cancelled) return;
        if (resp.ok && data.ok && data.user && data.user.backendVerified === true) {
          setAuthUser({ ...data.user, mfaRequired: Boolean(data.mfa_required), mfaVerified: Boolean(data.mfa_verified) });
          setAuthToken(saved);
        } else {
          try {
            window.sessionStorage.removeItem(TAB_SESSION_KEY);
          } catch {
            // ignore
          }
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setAuthReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!authReady) return;
    try {
      if (authToken) window.sessionStorage.setItem(TAB_SESSION_KEY, authToken);
      else window.sessionStorage.removeItem(TAB_SESSION_KEY);
    } catch {
      // Storage blocked: the person simply signs in again after a reload.
    }
  }, [authToken, authReady]);

  const handleAuthenticated = useCallback(
    (user: AuthenticatedUser, token: string | null, options?: { viaQr?: boolean }) => {
      if (user.backendVerified !== true || !token) {
        return;
      }
      qrSessionActiveRef.current = Boolean(options?.viaQr);
      setAuthUser(user);
      setAuthToken(token);
      toast.success(`Signed in as ${user.displayName || user.userId}`);
    },
    []
  );

  const handleSignOut = useCallback(async () => {
    if (signingOut) return;
    setSigningOut(true);
    const tokenToRevoke = authToken;
    qrSessionActiveRef.current = false;
    setAuthUser(null);
    setAuthToken(null);
    toast.info('You have been signed out.');
    try {
      if (tokenToRevoke) {
        await fetch('/api/auth/logout', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${tokenToRevoke}`,
            'X-Requested-With': 'ReturnsFraudConsole',
          },
        }).catch(() => {});
      }
      disableGoogleAutoSignIn();
    } finally {
      setSigningOut(false);
    }
  }, [authToken, signingOut]);

  const handleDismissQrRequest = useCallback(() => {
    setPendingQrRequest(null);
    setQrDecisionStatus(null);
    clearQrParamsFromUrl();
  }, []);

  const handleQrApprovalDecision = useCallback(
    async (decision: 'approve' | 'reject') => {
      if (!pendingQrRequest || !authToken || qrDecisionSubmitting) return;
      setQrDecisionSubmitting(true);
      setQrDecisionStatus(null);
      try {
        const endpoint =
          decision === 'approve' ? '/api/auth/qr/approve' : '/api/auth/qr/reject';
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${authToken}`,
            'X-Requested-With': 'ReturnsFraudConsole',
          },
          body: JSON.stringify(
            decision === 'approve'
              ? {
                  sessionId: pendingQrRequest.sessionId,
                  confirmCode: pendingQrRequest.confirmCode,
                }
              : { sessionId: pendingQrRequest.sessionId }
          ),
        });
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          error?: string;
        };
        if (!res.ok || !data.ok) {
          setQrDecisionStatus({
            type: 'error',
            message: data.error ?? 'Unable to process QR sign-in request.',
          });
          return;
        }
        clearQrParamsFromUrl();
        setQrDecisionStatus({
          type: 'success',
          message:
            decision === 'approve'
              ? 'Sign-in approved. Your other browser will unlock automatically.'
              : 'Sign-in request declined.',
        });
        window.setTimeout(() => {
          setPendingQrRequest(null);
          setQrDecisionStatus(null);
        }, 1800);
      } catch {
        setQrDecisionStatus({
          type: 'error',
          message: 'Network error while sending QR approval.',
        });
      } finally {
        setQrDecisionSubmitting(false);
      }
    },
    [authToken, pendingQrRequest, qrDecisionSubmitting]
  );

  const handleManualQrApprove = useCallback(async () => {
    if (!authToken || manualQrSubmitting) return;
    const cleanCode = manualQrCode.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!/^[A-Z0-9]{6}$/.test(cleanCode)) {
      setManualQrStatus({
        type: 'error',
        message: 'Enter the 6-character code displayed below the QR code.',
      });
      return;
    }
    setManualQrSubmitting(true);
    setManualQrStatus(null);
    try {
      const res = await fetch('/api/auth/qr/approve', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
          'X-Requested-With': 'ReturnsFraudConsole',
        },
        body: JSON.stringify({ confirmCode: cleanCode }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        setManualQrStatus({
          type: 'error',
          message: data.error ?? 'Unable to approve that QR code.',
        });
        return;
      }
      setManualQrStatus({
        type: 'success',
        message: 'Sign-in approved. The other browser will unlock automatically.',
      });
      setManualQrCode('');
      window.setTimeout(() => {
        setManualQrModalOpen(false);
        setManualQrStatus(null);
      }, 1800);
    } catch {
      setManualQrStatus({
        type: 'error',
        message: 'Network error while approving QR code.',
      });
    } finally {
      setManualQrSubmitting(false);
    }
  }, [authToken, manualQrCode, manualQrSubmitting]);

  if (!authReady) {
    return <main className="min-h-screen bg-black" />;
  }

  if (!authUser || authUser.backendVerified !== true || !authToken) {
    if (showLanding) {
      return (
        <LandingView
          onSignIn={() => {
            setShowLanding(false);
            window.scrollTo(0, 0);
          }}
        />
      );
    }
    return (
      <AuthGateView
        onAuthenticated={handleAuthenticated}
        pendingQrRequest={pendingQrRequest}
        initialVerificationRedirect={initialVerificationRedirect}
        onShowHome={() => {
          setShowLanding(true);
          window.scrollTo(0, 0);
        }}
      />
    );
  }

  // Enforce MFA enrollment & verification gate whenever MFA is required for the session
  if (authUser.mfaRequired && authUser.mfaVerified !== true) {
    return (
      <MfaGateView
        user={authUser}
        token={authToken}
        signingOut={signingOut}
        pendingQrRequest={pendingQrRequest}
        onMfaCompleted={(verifiedUser, upgradedToken) => {
          setAuthUser(verifiedUser);
          setAuthToken(upgradedToken);
        }}
        onSignOut={handleSignOut}
      />
    );
  }

  const manualQrApprovalOverlay = manualQrModalOpen && (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80"
      role="dialog"
      aria-modal="true"
      aria-labelledby="manual-qr-approve-title"
    >
      <div className="w-full max-w-sm bg-neutral-950 border border-neutral-800 rounded-lg p-6 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <QrCode size={16} className="text-pink-500 shrink-0" aria-hidden="true" />
            <h2 id="manual-qr-approve-title" className="text-sm font-semibold text-white">
              Approve QR Sign-In Code
            </h2>
          </div>
          <button
            type="button"
            onClick={() => {
              setManualQrModalOpen(false);
              setManualQrStatus(null);
            }}
            aria-label="Close QR approval dialog"
            className="p-1 text-neutral-400 hover:text-white cursor-pointer"
          >
            <X size={15} />
          </button>
        </div>

        <p className="text-xs text-neutral-400 leading-relaxed">
          Enter the 6-character Verification Code shown beneath the QR code on the browser you want
          to unlock.
        </p>

        <input
          type="text"
          value={manualQrCode}
          maxLength={6}
          onChange={(e) =>
            setManualQrCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6))
          }
          placeholder="A1B2C3"
          aria-label="6-character QR verification code"
          className="w-full h-11 px-3 text-center font-mono text-lg tracking-[0.24em] uppercase bg-black border border-neutral-800 rounded-md text-white placeholder:text-neutral-600 focus:border-neutral-400 focus:outline-none tabular-nums"
        />

        {manualQrStatus && (
          <p
            role={manualQrStatus.type === 'error' ? 'alert' : 'status'}
            className={`text-xs ${
              manualQrStatus.type === 'error' ? 'text-red-400' : 'text-emerald-400'
            }`}
          >
            {manualQrStatus.message}
          </p>
        )}

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            disabled={manualQrSubmitting}
            onClick={() => {
              setManualQrModalOpen(false);
              setManualQrStatus(null);
            }}
            className="h-9 text-xs font-medium text-neutral-200 bg-black border border-neutral-800 rounded-md hover:border-neutral-600 hover:text-white disabled:opacity-50 cursor-pointer transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={manualQrSubmitting || manualQrCode.length !== 6}
            onClick={() => void handleManualQrApprove()}
            className="h-9 text-xs font-semibold text-black bg-white rounded-md hover:bg-neutral-200 disabled:opacity-50 cursor-pointer transition-colors"
          >
            {manualQrSubmitting ? 'Approving...' : 'Approve Sign-In'}
          </button>
        </div>
      </div>
    </div>
  );

  const qrApprovalOverlay = pendingQrRequest && (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80"
      role="dialog"
      aria-modal="true"
      aria-labelledby="qr-approve-title"
    >
      <div className="w-full max-w-sm bg-neutral-950 border border-neutral-800 rounded-lg p-6 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldCheck size={16} className="text-pink-500 shrink-0" aria-hidden="true" />
            <h2 id="qr-approve-title" className="text-sm font-semibold text-white">
              Approve QR Sign-In
            </h2>
          </div>
          <button
            type="button"
            onClick={handleDismissQrRequest}
            aria-label="Close QR approval dialog"
            className="p-1 text-neutral-400 hover:text-white cursor-pointer"
          >
            <X size={15} />
          </button>
        </div>

        <p className="text-xs text-neutral-400 leading-relaxed">
          Confirm that the verification code below matches the screen you scanned before approving
          access as{' '}
          <span className="font-mono text-neutral-200">
            {authUser.isAdmin ? (authUser.displayName || authUser.userId) : (authUser.email ?? authUser.userId)}
          </span>
          .
        </p>

        <div className="py-3 px-4 bg-black border border-neutral-800 rounded-md text-center">
          <div className="text-[10px] font-mono uppercase tracking-wider text-neutral-500">
            Verification Code
          </div>
          <div className="mt-1 font-mono text-xl font-semibold tracking-[0.22em] text-white tabular-nums">
            {pendingQrRequest.confirmCode}
          </div>
        </div>

        {qrDecisionStatus && (
          <p
            role={qrDecisionStatus.type === 'error' ? 'alert' : 'status'}
            className={`text-xs ${
              qrDecisionStatus.type === 'error' ? 'text-red-400' : 'text-emerald-400'
            }`}
          >
            {qrDecisionStatus.message}
          </p>
        )}

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            disabled={qrDecisionSubmitting}
            onClick={() => void handleQrApprovalDecision('reject')}
            className="h-9 text-xs font-medium text-neutral-200 bg-black border border-neutral-800 rounded-md hover:border-neutral-600 hover:text-white disabled:opacity-50 cursor-pointer transition-colors"
          >
            Deny
          </button>
          <button
            type="button"
            disabled={qrDecisionSubmitting}
            onClick={() => void handleQrApprovalDecision('approve')}
            className="h-9 text-xs font-semibold text-black bg-white rounded-md hover:bg-neutral-200 disabled:opacity-50 cursor-pointer transition-colors"
          >
            {qrDecisionSubmitting ? 'Approving...' : 'Approve Sign-In'}
          </button>
        </div>
      </div>
    </div>
  );

  // Signing in with Google + passing backend & MFA verification grants full access to the platform
  // AUTH-09: the server only issues a session to accounts that are verified and active, so any session it
  // marks as backend-verified is admitted, whatever the sign-in method.
  if (authUser.backendVerified === true) {
    return (
      <>
        <WorkspaceApp
          authUser={authUser}
          authToken={authToken}
          signingOut={signingOut}
          onUserUpdated={setAuthUser}
          onSessionUpgraded={(updatedUser, upgradedToken) => {
            setAuthUser(updatedUser);
            setAuthToken(upgradedToken);
          }}
          onOpenQrCodeApproval={() => {
            setManualQrStatus(null);
            setManualQrCode('');
            setManualQrModalOpen(true);
          }}
          onSignOut={handleSignOut}
        />
        {qrApprovalOverlay}
        {manualQrApprovalOverlay}
      </>
    );
  }

  // Non-Google merchant/user sessions redirect to camohg@gmail.com for verification
  const merchantMailtoHref = buildVerificationMailtoHref({
    accountIdentifier: authUser.email ?? authUser.userId,
    displayName: authUser.displayName,
    method: 'signin',
  });
  return (
    <main className="min-h-screen bg-black text-neutral-100 flex items-center justify-center p-4">
      <div className="w-full max-w-sm bg-neutral-950 border border-neutral-800 rounded-lg p-6 space-y-4">
        <div className="flex justify-center">
          <TuduLogo size="md" />
        </div>
        <div className="text-center space-y-1">
          <h1 className="font-display text-sm font-semibold text-white">
            Waiting for Approval
          </h1>
          <p className="text-xs text-neutral-400 leading-relaxed">
            Your account has not been approved by the administrator yet. You will be able to use the
            workspace as soon as it is approved.
          </p>
        </div>
        <a
          href={merchantMailtoHref}
          className="w-full h-10 inline-flex items-center justify-center gap-2 text-xs font-semibold text-black bg-white rounded-md hover:bg-neutral-200 transition-colors"
        >
          <Mail size={14} aria-hidden="true" />
          <span>Request Verification via Email</span>
        </a>
        <button
          type="button"
          onClick={() => void handleSignOut()}
          disabled={signingOut}
          className="w-full h-9 inline-flex items-center justify-center gap-2 text-xs font-medium text-neutral-200 bg-black border border-neutral-800 rounded-md hover:border-neutral-600 hover:text-white disabled:opacity-50 cursor-pointer transition-colors"
        >
          <LogOut size={13} aria-hidden="true" />
          <span>{signingOut ? 'Signing Out...' : 'Sign Out'}</span>
        </button>
      </div>
      {qrApprovalOverlay}
    </main>
  );
}

export function App() {
  return (
    <ErrorBoundary>
      <AuthGatedApp />
    </ErrorBoundary>
  );
}

export default App;
