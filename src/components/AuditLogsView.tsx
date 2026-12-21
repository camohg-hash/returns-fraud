import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { resolveRequestMerchantId } from '../engine/tenants';
import { copyText } from '../copyText';
import { listWorkspace, putWorkspaceBulk, sessionAuthHeader } from '../workspaceApi';
import { recordSearchInteraction } from '../hooks/useInteractionAnalytics';
import {
  ArrowUpDown,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  FileJson,
  Flag,
  Lock,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Trash2,
  User,
  X,
} from 'lucide-react';
import {
  AuditLogEntry,
  Decision,
  DecisionAction,
  REASON_CODE_CATALOG,
  REASON_CODES_BY_CATEGORY,
  ReturnRequest,
  RuleConfig,
} from '../engine/models';
import {
  formatCurrency,
  formatDomainLabel,
  formatReasonLabel,
  formatRefundGateLabel,
} from '../engine/agent';
import { DecisionLabel, RiskRuler } from './RiskRuler';
import { AuditFlagTrendChart } from './AuditFlagTrendChart';
import { FraudHeatmap } from './FraudHeatmap';
import {
  AuditDateAxis,
  getEntryAxisDate,
  isEntryFlagged,
} from '../engine/auditTrend';
import {
  FraudHeatmapSelection,
  matchesHeatmapSelection,
} from '../engine/fraudHeatmap';
import {
  AuditCaseReviewRecord,
  AuditReviewStatus,
  buildAuditCsvFilename,
  buildAuditLogCsv,
} from '../engine/auditCsv';
import { toast, useToast } from '../toast';

interface ServerDecisionLedgerRecord {
  decision_id: string;
  request_id: string;
  source: string;
  endpoint: string;
  scored_at: string;
  latency_ms: number;
  idempotency_key: string | null;
  routing_action: string;
  cli: string;
  decision: Decision;
  request: ReturnRequest;
}

interface AuditLogsViewProps {
  workspaceLogs: AuditLogEntry[];
  /** Merchant Scope: 'all', 'unassigned', or one shop ID. The log shows only that shop's decisions. */
  merchantScope?: string;
  config: RuleConfig;
  canExportCsv?: boolean;
  canClearLogs?: boolean;
  onSimulateRequest: (req: ReturnRequest) => void;
  onInspectInQueue?: (req: ReturnRequest) => void;
  onOpenEvaluator: () => void;
  onClearWorkspaceLogs: () => void;
}

type OriginFilter = 'all' | 'server' | 'workspace';
type ReviewStatus = AuditReviewStatus;
type ReviewFilter = 'all' | ReviewStatus;
type InspectorTab = 'request_json' | 'structured' | 'full_record';
type CaseReviewRecord = AuditCaseReviewRecord;

function formatUtcTimestamp(iso: string): { date: string; time: string; full: string } {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) {
    return { date: iso, time: '', full: iso };
  }
  const isoStr = d.toISOString();
  return {
    date: isoStr.slice(0, 10),
    time: `${isoStr.slice(11, 23)}Z`,
    full: isoStr,
  };
}

export function AuditLogsView({
  workspaceLogs: allWorkspaceLogs,
  merchantScope = 'all',
  config,
  canExportCsv = false,
  canClearLogs = false,
  onSimulateRequest,
  onInspectInQueue,
  onOpenEvaluator,
  onClearWorkspaceLogs,
}: AuditLogsViewProps) {
  const entryInScope = useCallback(
    (entry: AuditLogEntry) =>
      merchantScope === 'all' || resolveRequestMerchantId(entry.request) === merchantScope,
    [merchantScope]
  );
  const workspaceLogs = useMemo(
    () => allWorkspaceLogs.filter(entryInScope),
    [allWorkspaceLogs, entryInScope]
  );
  const [serverLogs, setServerLogs] = useState<AuditLogEntry[]>([]);
  // Older decisions are loaded page by page; null = everything is loaded.
  const [serverNextOffset, setServerNextOffset] = useState<number | null>(null);
  const [serverTotal, setServerTotal] = useState<number | null>(null);
  const [loadingServer, setLoadingServer] = useState(true);
  const [serverError, setServerError] = useState<string | null>(null);
  useToast(serverError, 'error');
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);

  const [actionFilter, setActionFilter] = useState<'all' | DecisionAction>('all');
  const [flaggedFilter, setFlaggedFilter] = useState<'all' | 'flagged' | 'non_flagged'>('all');
  const [trendDateAxis, setTrendDateAxis] = useState<AuditDateAxis>('return_date');
  const [selectedDateFilter, setSelectedDateFilter] = useState<string | null>(null);
  const [heatmapSelection, setHeatmapSelection] =
    useState<FraudHeatmapSelection | null>(null);
  const [originFilter, setOriginFilter] = useState<OriginFilter>('all');
  const [reviewFilter, setReviewFilter] = useState<ReviewFilter>('all');
  const [customerIdFilter, setCustomerIdFilter] = useState('');
  const [minRiskScore, setMinRiskScore] = useState('');
  const [maxRiskScore, setMaxRiskScore] = useState('');
  const [sortOrder, setSortOrder] = useState<'newest' | 'oldest'>('newest');
  const [searchQuery, setSearchQuery] = useState('');

  const [selectedDecisionId, setSelectedDecisionId] = useState<string | null>(null);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('request_json');
  const [copiedType, setCopiedType] = useState<'request' | 'record' | null>(null);
  const [exportedCsvCount, setExportedCsvCount] = useState<number | null>(null);
  const [downloadedWorkspaceCsvCount, setDownloadedWorkspaceCsvCount] = useState<number | null>(
    null
  );
  const [clearingServer, setClearingServer] = useState(false);
  const [reviews, setReviews] = useState<Record<string, CaseReviewRecord>>({});
  // Case reviews are saved on the server (PostgreSQL). `savedReviews` remembers what the server has.
  const savedReviews = useRef<Record<string, string>>({});
  const [reviewsLoaded, setReviewsLoaded] = useState(false);

  const dossierRef = useRef<HTMLElement | null>(null);
  const globalSearchInputRef = useRef<HTMLInputElement | null>(null);
  const exportFeedbackTimerRef = useRef<number | null>(null);
  const workspaceCsvTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (exportFeedbackTimerRef.current !== null) {
        window.clearTimeout(exportFeedbackTimerRef.current);
      }
      if (workspaceCsvTimerRef.current !== null) {
        window.clearTimeout(workspaceCsvTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void listWorkspace<CaseReviewRecord>('case_review').then((records) => {
      if (cancelled) return;
      const loaded: Record<string, CaseReviewRecord> = {};
      const known: Record<string, string> = {};
      for (const rec of records) {
        if (rec.data && typeof rec.data === 'object') {
          loaded[rec.id] = rec.data;
          known[rec.id] = JSON.stringify(rec.data);
        }
      }
      savedReviews.current = known;
      setReviews(loaded);
      setReviewsLoaded(true);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!reviewsLoaded) return;
    const changed = Object.entries(reviews).filter(
      ([id, rec]) => savedReviews.current[id] !== JSON.stringify(rec)
    );
    if (changed.length === 0) return;
    void putWorkspaceBulk(
      'case_review',
      changed.map(([id, data]) => ({ id, data }))
    ).then((res) => {
      if (res.ok) {
        for (const [id, data] of changed) savedReviews.current[id] = JSON.stringify(data);
      }
    });
  }, [reviews, reviewsLoaded]);

  const fetchServerDecisions = useCallback(async (offset = 0) => {
    setLoadingServer(true);
    setServerError(null);
    try {
      const resp = await fetch('/api/console/try', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'ReturnsFraudConsole', ...sessionAuthHeader(),
        },
        body: JSON.stringify({
          method: 'GET',
          path: `/api/v1/decisions?limit=200&offset=${offset}${
            merchantScope !== 'all' ? `&merchant_id=${encodeURIComponent(merchantScope)}` : ''
          }`,
          sourceHeader: 'audit-logs-view',
        }),
      });
      const json = (await resp.json().catch(() => ({}))) as {
        decisions?: ServerDecisionLedgerRecord[];
        next_offset?: number | null;
        total?: number;
        error?: { message?: string } | string;
      };
      if (!resp.ok) {
        const msg =
          typeof json.error === 'string'
            ? json.error
            : json.error?.message || 'Unable to fetch server decision ledger.';
        setServerError(msg);
        return;
      }
      const mapped: AuditLogEntry[] = (Array.isArray(json.decisions) ? json.decisions : []).map(
        (rec) => ({
          decision_id: rec.decision_id,
          request_id: rec.request_id,
          origin: 'server',
          source: rec.source,
          endpoint: rec.endpoint,
          scored_at: rec.scored_at,
          latency_ms: rec.latency_ms,
          idempotency_key: rec.idempotency_key,
          routing_action: rec.routing_action,
          decision: rec.decision,
          request: rec.request,
        })
      );
      setServerLogs((prev) => (offset > 0 ? [...prev, ...mapped] : mapped));
      setServerNextOffset(typeof json.next_offset === 'number' ? json.next_offset : null);
      setServerTotal(typeof json.total === 'number' ? json.total : null);
      setLastSyncedAt(new Date().toISOString());
    } catch {
      setServerError('Could not connect to the server decision ledger.');
    } finally {
      setLoadingServer(false);
    }
  }, [merchantScope]);

  useEffect(() => {
    void fetchServerDecisions();
  }, [fetchServerDecisions]);

  const allLogs = useMemo(() => {
    const byId = new Map<string, AuditLogEntry>();
    for (const item of serverLogs) {
      byId.set(item.decision_id, item);
    }
    // QUEUE-05: the server's saved record is the truth. A browser entry is added only for a return the server
    // has no scoring entry for, and each return appears once.
    const serverRequestIds = new Set(serverLogs.map((e) => e.request_id));
    for (const item of workspaceLogs) {
      const isOverride = item.source.startsWith('manual_override_');
      if (!isOverride && serverRequestIds.has(item.request_id)) continue;
      if (!byId.has(item.decision_id)) {
        byId.set(item.decision_id, item);
      }
    }
    const merged = Array.from(byId.values());
    merged.sort((a, b) => {
      const ta = new Date(a.scored_at).getTime() || 0;
      const tb = new Date(b.scored_at).getTime() || 0;
      return sortOrder === 'newest' ? tb - ta : ta - tb;
    });
    return merged;
  }, [serverLogs, workspaceLogs, sortOrder]);

  const sortedWorkspaceLogs = useMemo(() => {
    return [...workspaceLogs].sort((a, b) => {
      const ta = new Date(a.scored_at).getTime() || 0;
      const tb = new Date(b.scored_at).getTime() || 0;
      return sortOrder === 'newest' ? tb - ta : ta - tb;
    });
  }, [workspaceLogs, sortOrder]);

  const uniqueCustomerIds = useMemo(() => {
    const ids = new Set<string>();
    for (const entry of allLogs) {
      if (entry.request.customer.customer_id) {
        ids.add(entry.request.customer.customer_id);
      }
    }
    return Array.from(ids).sort((a, b) => a.localeCompare(b));
  }, [allLogs]);

  const parsedScoreRange = useMemo(() => {
    const rawMin = minRiskScore.trim() === '' ? null : Number(minRiskScore);
    const rawMax = maxRiskScore.trim() === '' ? null : Number(maxRiskScore);
    const min =
      rawMin !== null && Number.isFinite(rawMin)
        ? Math.max(0, Math.min(100, rawMin))
        : null;
    const max =
      rawMax !== null && Number.isFinite(rawMax)
        ? Math.max(0, Math.min(100, rawMax))
        : null;
    return { min, max };
  }, [minRiskScore, maxRiskScore]);

  const activeScorePreset = useMemo(() => {
    const { min, max } = parsedScoreRange;
    if (min === null && max === null) return 'all';
    if ((min === null || min === 0) && max === 34) return 'low';
    if (min === 35 && max === 64) return 'medium';
    if (min === 65 && (max === null || max === 100)) return 'high';
    if (min === 85 && (max === null || max === 100)) return 'critical';
    return 'custom';
  }, [parsedScoreRange]);

  const handleScorePresetChange = (preset: string) => {
    switch (preset) {
      case 'all':
        setMinRiskScore('');
        setMaxRiskScore('');
        break;
      case 'low':
        setMinRiskScore('0');
        setMaxRiskScore('34');
        break;
      case 'medium':
        setMinRiskScore('35');
        setMaxRiskScore('64');
        break;
      case 'high':
        setMinRiskScore('65');
        setMaxRiskScore('100');
        break;
      case 'critical':
        setMinRiskScore('85');
        setMaxRiskScore('100');
        break;
      default:
        break;
    }
  };

  const handleResetFilters = useCallback(() => {
    setActionFilter('all');
    setFlaggedFilter('all');
    setSelectedDateFilter(null);
    setHeatmapSelection(null);
    setOriginFilter('all');
    setReviewFilter('all');
    setCustomerIdFilter('');
    setMinRiskScore('');
    setMaxRiskScore('');
    setSearchQuery('');
  }, []);

  const filteredLogs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const custQuery = customerIdFilter.trim().toLowerCase();
    const { min: minScore, max: maxScore } = parsedScoreRange;

    return allLogs.filter((entry) => {
      if (actionFilter !== 'all' && entry.decision.action !== actionFilter) {
        return false;
      }
      if (flaggedFilter !== 'all') {
        const flagged = isEntryFlagged(entry);
        if (flaggedFilter === 'flagged' && !flagged) return false;
        if (flaggedFilter === 'non_flagged' && flagged) return false;
      }
      if (selectedDateFilter) {
        const entryDate = getEntryAxisDate(entry, trendDateAxis);
        if (entryDate !== selectedDateFilter) return false;
      }
      if (heatmapSelection && !matchesHeatmapSelection(entry, heatmapSelection)) {
        return false;
      }
      if (originFilter !== 'all' && entry.origin !== originFilter) {
        return false;
      }
      const caseReviewStatus: ReviewStatus = reviews[entry.decision_id]?.status ?? 'pending';
      if (reviewFilter !== 'all' && caseReviewStatus !== reviewFilter) {
        return false;
      }
      if (
        custQuery &&
        !entry.request.customer.customer_id.toLowerCase().includes(custQuery)
      ) {
        return false;
      }
      if (minScore !== null && entry.decision.risk_score < minScore) {
        return false;
      }
      if (maxScore !== null && entry.decision.risk_score > maxScore) {
        return false;
      }
      if (!q) return true;
      const inId = entry.decision_id.toLowerCase().includes(q);
      const inReqId = entry.request_id.toLowerCase().includes(q);
      const inSource = entry.source.toLowerCase().includes(q);
      const inEndpoint = entry.endpoint.toLowerCase().includes(q);
      const inCustomer =
        entry.request.customer.customer_id.toLowerCase().includes(q) ||
        entry.request.customer.email.toLowerCase().includes(q);
      const inReason = entry.request.reason.toLowerCase().includes(q);
      const inReasonCode =
        (entry.decision.reason_code?.code ?? '').toLowerCase().includes(q) ||
        (entry.decision.reason_code?.label ?? '').toLowerCase().includes(q) ||
        (entry.decision.escalation_code?.code ?? '').toLowerCase().includes(q) ||
        (reviews[entry.decision_id]?.reason_code ?? '').toLowerCase().includes(q);
      const inNote = (reviews[entry.decision_id]?.note ?? '').toLowerCase().includes(q);
      const inSignals = entry.decision.signals.some((s) =>
        s.name.toLowerCase().includes(q)
      );
      return (
        inId ||
        inReqId ||
        inSource ||
        inEndpoint ||
        inCustomer ||
        inReason ||
        inReasonCode ||
        inNote ||
        inSignals
      );
    });
  }, [
    allLogs,
    actionFilter,
    flaggedFilter,
    selectedDateFilter,
    trendDateAxis,
    heatmapSelection,
    originFilter,
    reviewFilter,
    customerIdFilter,
    parsedScoreRange,
    searchQuery,
    reviews,
  ]);

  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (trimmed.length < 2) return;
    const timer = window.setTimeout(() => {
      recordSearchInteraction({
        query: trimmed,
        view: 'audit_logs',
        resultCount: filteredLogs.length,
      });
    }, 600);
    return () => window.clearTimeout(timer);
  }, [searchQuery, filteredLogs.length]);

  const selectedIndex = useMemo(() => {
    if (filteredLogs.length === 0) return -1;
    if (selectedDecisionId) {
      const idx = filteredLogs.findIndex((e) => e.decision_id === selectedDecisionId);
      if (idx >= 0) return idx;
    }
    return 0;
  }, [filteredLogs, selectedDecisionId]);

  const selectedEntry = selectedIndex >= 0 ? filteredLogs[selectedIndex] : null;

  const handleSelectCase = useCallback((decisionId: string, scrollOnCompact = false) => {
    setSelectedDecisionId(decisionId);
    if (scrollOnCompact && window.innerWidth < 1024 && dossierRef.current) {
      dossierRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, []);

  const handleStepCase = useCallback(
    (delta: number) => {
      if (filteredLogs.length === 0) return;
      const current = selectedIndex >= 0 ? selectedIndex : 0;
      const nextIndex = Math.max(0, Math.min(filteredLogs.length - 1, current + delta));
      setSelectedDecisionId(filteredLogs[nextIndex].decision_id);
    },
    [filteredLogs, selectedIndex]
  );

  // Keyboard navigation (ArrowUp/ArrowDown or k/j) for rapid sequential case review
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === '/') {
        event.preventDefault();
        globalSearchInputRef.current?.focus();
      } else if (event.key === 'ArrowDown' || event.key === 'j') {
        event.preventDefault();
        handleStepCase(1);
      } else if (event.key === 'ArrowUp' || event.key === 'k') {
        event.preventDefault();
        handleStepCase(-1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleStepCase]);

  const handleUpdateReviewStatus = (
    decisionId: string,
    status: ReviewStatus,
    entry?: AuditLogEntry
  ) => {
    toast.success('Review status updated');
    setReviews((prev) => {
      const existing = prev[decisionId];
      if (status === 'pending' && (!existing || !existing.note.trim())) {
        const next = { ...prev };
        delete next[decisionId];
        return next;
      }
      let nextCode = existing?.reason_code;
      if (status === 'escalated') {
        if (!nextCode || !nextCode.startsWith('ESC-')) {
          nextCode = entry?.decision.escalation_code?.code ?? 'ESC-305';
        }
      } else if (status === 'reviewed') {
        if (!nextCode) {
          nextCode = entry?.decision.reason_code?.code ?? 'REV-101';
        }
      } else {
        nextCode = undefined;
      }
      return {
        ...prev,
        [decisionId]: {
          status,
          reason_code: nextCode,
          note: existing?.note ?? '',
          updated_at: new Date().toISOString(),
        },
      };
    });
  };

  const handleUpdateReviewReasonCode = (decisionId: string, reasonCode: string) => {
    setReviews((prev) => {
      const existing = prev[decisionId];
      return {
        ...prev,
        [decisionId]: {
          status: existing?.status ?? 'reviewed',
          reason_code: reasonCode || undefined,
          note: existing?.note ?? '',
          updated_at: new Date().toISOString(),
        },
      };
    });
  };

  const handleUpdateReviewNote = (decisionId: string, note: string) => {
    setReviews((prev) => {
      const existing = prev[decisionId];
      return {
        ...prev,
        [decisionId]: {
          status: existing?.status ?? 'pending',
          reason_code: existing?.reason_code,
          note,
          updated_at: new Date().toISOString(),
        },
      };
    });
  };

  const stats = useMemo(() => {
    const total = allLogs.length;
    const serverCount = allLogs.filter((e) => e.origin === 'server').length;
    const workspaceCount = total - serverCount;
    const denied = allLogs.filter((e) => e.decision.action === 'deny');
    const review = allLogs.filter((e) => e.decision.action === 'manual_review');
    const flaggedValue = [...denied, ...review].reduce(
      (sum, e) => sum + e.decision.total_value,
      0
    );
    const avgRisk =
      total > 0
        ? allLogs.reduce((sum, e) => sum + e.decision.risk_score, 0) / total
        : 0;
    const denyPct = total > 0 ? Math.round((denied.length / total) * 100) : 0;
    return {
      total,
      serverCount,
      workspaceCount,
      deniedCount: denied.length,
      reviewCount: review.length,
      flaggedValue,
      avgRisk,
      denyPct,
    };
  }, [allLogs]);

  const handleCopyJson = async (type: 'request' | 'record') => {
    if (!selectedEntry) return;
    const text =
      type === 'request'
        ? JSON.stringify(selectedEntry.request, null, 2)
        : JSON.stringify(selectedEntry, null, 2);
    if (await copyText(text)) {
      setCopiedType(type);
      window.setTimeout(() => setCopiedType(null), 1600);
    } else {
      setCopiedType(null);
    }
  };

  const handleExportJson = () => {
    if (filteredLogs.length === 0) return;
    toast.success(`Exported ${filteredLogs.length} record${filteredLogs.length === 1 ? '' : 's'} as JSON`);
    const payload = {
      exported_at: new Date().toISOString(),
      total_records: filteredLogs.length,
      sort_order: sortOrder,
      filters: {
        action: actionFilter,
        flagged_status: flaggedFilter,
        date: selectedDateFilter,
        date_axis: trendDateAxis,
        heatmap_cell: heatmapSelection
          ? {
              tier: heatmapSelection.tier,
              time_window: heatmapSelection.bucketRangeLabel,
              granularity: heatmapSelection.granularity,
              time_source: heatmapSelection.timeSource,
            }
          : null,
        origin: originFilter,
        review_status: reviewFilter,
        customer_id: customerIdFilter.trim() || null,
        risk_score_range: {
          min: parsedScoreRange.min,
          max: parsedScoreRange.max,
        },
        search: searchQuery.trim() || null,
      },
      audit_logs: filteredLogs.map((entry) => ({
        ...entry,
        compliance_review: reviews[entry.decision_id] ?? {
          status: 'pending',
          note: '',
          updated_at: null,
        },
      })),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: 'application/json;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `returns-fraud-audit-logs-${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const handleExportSingleCase = () => {
    if (!selectedEntry) return;
    toast.success('Case exported');
    const payload = {
      exported_at: new Date().toISOString(),
      ...selectedEntry,
      compliance_review: reviews[selectedEntry.decision_id] ?? {
        status: 'pending',
        note: '',
        updated_at: null,
      },
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: 'application/json;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `case-${selectedEntry.request_id.toLowerCase()}-${selectedEntry.decision_id}.json`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const handleExportCsv = () => {
    if (!canExportCsv || filteredLogs.length === 0) return;
    toast.success(`Exported ${filteredLogs.length} record${filteredLogs.length === 1 ? '' : 's'} as CSV`);
    const csv = buildAuditLogCsv(filteredLogs, reviews);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = buildAuditCsvFilename({
      isFiltered: hasActiveFilters,
      actionFilter,
      flaggedFilter,
      originFilter,
      reviewFilter,
      selectedDate: selectedDateFilter,
    });
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);

    setExportedCsvCount(filteredLogs.length);
    if (exportFeedbackTimerRef.current !== null) {
      window.clearTimeout(exportFeedbackTimerRef.current);
    }
    exportFeedbackTimerRef.current = window.setTimeout(() => {
      setExportedCsvCount(null);
      exportFeedbackTimerRef.current = null;
    }, 2400);
  };

  const handleDownloadWorkspaceCsv = () => {
    if (!canExportCsv || sortedWorkspaceLogs.length === 0) return;
    toast.success('Workspace CSV downloaded');
    const csv = buildAuditLogCsv(sortedWorkspaceLogs, reviews);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = buildAuditCsvFilename({
      originFilter: 'workspace',
    });
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);

    setDownloadedWorkspaceCsvCount(sortedWorkspaceLogs.length);
    if (workspaceCsvTimerRef.current !== null) {
      window.clearTimeout(workspaceCsvTimerRef.current);
    }
    workspaceCsvTimerRef.current = window.setTimeout(() => {
      setDownloadedWorkspaceCsvCount(null);
      workspaceCsvTimerRef.current = null;
    }, 2400);
  };

  const handleClearServerLedger = async () => {
    if (!canClearLogs) return;
    setClearingServer(true);
    setServerError(null);
    try {
      const resp = await fetch('/api/console/try', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'ReturnsFraudConsole', ...sessionAuthHeader(),
        },
        body: JSON.stringify({
          method: 'DELETE',
          path: '/api/v1/decisions',
          sourceHeader: 'audit-logs-view',
        }),
      });
      if (resp.ok) {
        setServerLogs([]);
        toast.success('Server decision ledger cleared');
        setLastSyncedAt(new Date().toISOString());
      } else {
        setServerError('Unable to clear server decision ledger.');
      }
    } catch {
      setServerError('Network error while clearing server ledger.');
    } finally {
      setClearingServer(false);
    }
  };

  const hasActiveFilters =
    actionFilter !== 'all' ||
    flaggedFilter !== 'all' ||
    selectedDateFilter !== null ||
    heatmapSelection !== null ||
    originFilter !== 'all' ||
    reviewFilter !== 'all' ||
    customerIdFilter.trim().length > 0 ||
    parsedScoreRange.min !== null ||
    parsedScoreRange.max !== null ||
    searchQuery.trim().length > 0;

  const selectedReview: CaseReviewRecord = selectedEntry
    ? reviews[selectedEntry.decision_id] ?? {
        status: 'pending',
        note: '',
        updated_at: '',
      }
    : { status: 'pending', note: '', updated_at: '' };

  return (
    <div className="space-y-5">
      {/* 4-Column Compliance Summary Metric Strip */}
      <section
        aria-label="Compliance audit summary"
        className="bg-neutral-950 border border-neutral-800 rounded-lg grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 divide-x divide-neutral-800"
      >
        <div className="p-4">
          <p className="text-xs font-medium text-neutral-400">Audited Decisions</p>
          <p className="mt-1 font-mono text-2xl font-semibold text-white tabular-nums">
            {stats.total}
          </p>
          <p className="mt-1 text-xs text-neutral-500 font-mono tabular-nums">
            {stats.serverCount} API · {stats.workspaceCount} Workspace
          </p>
        </div>

        <div className="p-4">
          <p className="text-xs font-medium text-neutral-400">Denied Decisions</p>
          <p className="mt-1 font-mono text-2xl font-semibold text-red-400 tabular-nums">
            {stats.deniedCount}
          </p>
          <p className="mt-1 text-xs text-neutral-500 font-mono tabular-nums">
            {stats.denyPct}% of chronological log
          </p>
        </div>

        <div className="p-4">
          <p className="text-xs font-medium text-neutral-400">Manual Review</p>
          <p className="mt-1 font-mono text-2xl font-semibold text-amber-400 tabular-nums">
            {stats.reviewCount}
          </p>
          <p className="mt-1 text-xs text-neutral-500 font-mono tabular-nums">
            {formatCurrency(stats.flaggedValue)} flagged value
          </p>
        </div>

        <div className="p-4">
          <p className="text-xs font-medium text-neutral-400">Average Risk Score</p>
          <p className="mt-1 font-mono text-2xl font-semibold text-white tabular-nums">
            {stats.avgRisk.toFixed(1)}
          </p>
          <p className="mt-1 text-xs text-neutral-500 font-mono tabular-nums">
            Thresholds {config.manualReviewThreshold} / {config.denyThreshold}
          </p>
        </div>
      </section>

      {/* 30-Day Flagged vs. Non-Flagged Visual Activity Summary */}
      <AuditFlagTrendChart
        entries={allLogs}
        dateAxis={trendDateAxis}
        onChangeDateAxis={(nextAxis) => {
          setTrendDateAxis(nextAxis);
          setSelectedDateFilter(null);
        }}
        selectedDate={selectedDateFilter}
        onSelectDate={setSelectedDateFilter}
      />

      {/* D3 Fraud Heatmap: Time-of-Day x Customer Loyalty Tier */}
      <FraudHeatmap
        entries={allLogs}
        selection={heatmapSelection}
        onSelectCell={setHeatmapSelection}
      />

      {/* Global Search & Multi-Facet Filter Bar */}
      <section
        aria-label="Global audit log search and filters"
        className="bg-neutral-950 border border-neutral-800 rounded-lg divide-y divide-neutral-800"
      >
        {/* Row 1: Global Search, Customer ID Filter, and Compliance Actions */}
        <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5 flex-1 min-w-[260px]">
            {/* Global Search */}
            <div className="relative flex-1 min-w-[220px] max-w-md">
              <Search
                size={14}
                className="absolute left-3 top-1/2 -translate-y-1/2 text-neutral-500 pointer-events-none"
                aria-hidden="true"
              />
              <input
                ref={globalSearchInputRef}
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Global search: request, decision ID, email, signal… (/)"
                aria-label="Global search audit logs"
                className="w-full h-9 pl-8 pr-8 text-xs bg-black text-neutral-100 placeholder:text-neutral-600 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Clear global search"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-neutral-500 hover:text-white cursor-pointer"
                >
                  <X size={13} aria-hidden="true" />
                </button>
              )}
            </div>

            {/* Customer ID Filter */}
            <div className="relative w-48 shrink-0">
              <User
                size={13}
                className="absolute left-3 top-1/2 -translate-y-1/2 text-neutral-500 pointer-events-none"
                aria-hidden="true"
              />
              <input
                type="text"
                list="audit-customer-id-options"
                value={customerIdFilter}
                onChange={(e) => setCustomerIdFilter(e.target.value)}
                placeholder="Customer ID (e.g. C-02)"
                aria-label="Filter by customer ID"
                className="w-full h-9 pl-8 pr-7 text-xs font-mono bg-black text-neutral-100 placeholder:font-sans placeholder:text-neutral-600 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
              />
              <datalist id="audit-customer-id-options">
                {uniqueCustomerIds.map((cid) => (
                  <option key={cid} value={cid} />
                ))}
              </datalist>
              {customerIdFilter && (
                <button
                  type="button"
                  onClick={() => setCustomerIdFilter('')}
                  aria-label="Clear customer ID filter"
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-neutral-500 hover:text-white cursor-pointer"
                >
                  <X size={13} aria-hidden="true" />
                </button>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void fetchServerDecisions(0)}
              disabled={loadingServer}
              className="inline-flex items-center gap-1.5 h-9 px-3 text-xs font-medium text-neutral-200 bg-neutral-900 border border-neutral-800 rounded-md hover:bg-neutral-800 disabled:opacity-50 whitespace-nowrap cursor-pointer"
            >
              <RefreshCw
                size={13}
                className={loadingServer ? 'animate-spin' : ''}
                aria-hidden="true"
              />
              <span>Refresh</span>
            </button>

            <button
              type="button"
              onClick={handleExportJson}
              disabled={filteredLogs.length === 0}
              className="inline-flex items-center gap-1.5 h-9 px-3 text-xs font-medium text-neutral-200 bg-neutral-900 border border-neutral-800 rounded-md hover:bg-neutral-800 disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <FileJson size={13} aria-hidden="true" />
              <span>Export JSON</span>
            </button>

            <button
              type="button"
              onClick={handleExportCsv}
              disabled={!canExportCsv || filteredLogs.length === 0}
              aria-disabled={!canExportCsv || filteredLogs.length === 0}
              title={
                canExportCsv
                  ? `Export ${filteredLogs.length} visible audit log ${filteredLogs.length === 1 ? 'record' : 'records'} as CSV`
                  : 'Requires audit_logs:export_csv permission (Fraud Analyst or Store Manager)'
              }
              className={
                canExportCsv
                  ? 'inline-flex items-center gap-1.5 h-9 px-3.5 text-xs font-semibold text-black bg-white rounded-md hover:bg-neutral-200 disabled:opacity-40 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 cursor-pointer'
                  : 'inline-flex items-center gap-1.5 h-9 px-3.5 text-xs font-medium text-neutral-400 bg-neutral-900 border border-neutral-800 rounded-md cursor-not-allowed whitespace-nowrap shrink-0'
              }
            >
              {!canExportCsv ? (
                <>
                  <Lock size={13} className="text-neutral-500" aria-hidden="true" />
                  <span>Export CSV</span>
                  <span className="font-mono text-[11px] text-neutral-500 tabular-nums">
                    ({filteredLogs.length})
                  </span>
                </>
              ) : exportedCsvCount !== null ? (
                <>
                  <Check size={13} className="text-emerald-700" aria-hidden="true" />
                  <span className="font-mono tabular-nums">
                    Exported {exportedCsvCount} {exportedCsvCount === 1 ? 'row' : 'rows'}
                  </span>
                </>
              ) : (
                <>
                  <Download size={13} aria-hidden="true" />
                  <span>Export CSV</span>
                  <span className="font-mono text-[11px] opacity-70 tabular-nums">
                    ({filteredLogs.length})
                  </span>
                </>
              )}
            </button>
          </div>
        </div>

        {/* Row 2: Decision, Risk Score Range, Origin, Review Status, Sort & Reset */}
        <div className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2.5 bg-black/40">
          <div className="flex flex-wrap items-center gap-2.5">
            {/* Decision Filter */}
            <div
              className="flex items-center gap-1 p-1 bg-neutral-900 border border-neutral-800 rounded-md"
              role="group"
              aria-label="Filter by decision"
            >
              {(
                [
                  { id: 'all', label: 'All Decisions' },
                  { id: 'approve', label: 'Approve' },
                  { id: 'manual_review', label: 'Manual Review' },
                  { id: 'deny', label: 'Deny' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActionFilter(tab.id)}
                  className={`px-2.5 py-1 text-xs font-medium rounded-sm transition-colors whitespace-nowrap cursor-pointer ${
                    actionFilter === tab.id
                      ? 'bg-white text-black font-semibold'
                      : 'text-neutral-400 hover:text-white'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {/* Risk Score Range Filter (Preset + Min / Max) */}
            <div
              className="flex items-center gap-1.5 h-9 px-2.5 bg-black border border-neutral-800 rounded-md"
              role="group"
              aria-label="Filter by risk score range"
            >
              <span className="text-[11px] font-medium text-neutral-400 whitespace-nowrap">
                Risk Score
              </span>
              <select
                value={activeScorePreset}
                onChange={(e) => handleScorePresetChange(e.target.value)}
                aria-label="Risk score range preset"
                className="h-7 px-1.5 text-xs font-medium text-neutral-100 bg-neutral-900 border border-neutral-800 rounded-sm focus:border-neutral-400 focus:outline-none cursor-pointer"
              >
                <option value="all">Any (0–100)</option>
                <option value="low">Low (0–34)</option>
                <option value="medium">Medium (35–64)</option>
                <option value="high">High (65–100)</option>
                <option value="critical">Critical (85–100)</option>
                {activeScorePreset === 'custom' && (
                  <option value="custom">Custom</option>
                )}
              </select>
              <input
                type="number"
                min={0}
                max={100}
                step={1}
                value={minRiskScore}
                onChange={(e) => setMinRiskScore(e.target.value)}
                placeholder="Min"
                aria-label="Minimum risk score"
                className="w-14 h-7 px-2 text-xs font-mono tabular-nums text-neutral-100 placeholder:text-neutral-600 bg-neutral-950 border border-neutral-800 rounded-sm focus:border-neutral-400 focus:outline-none"
              />
              <span className="text-xs text-neutral-600" aria-hidden="true">
                –
              </span>
              <input
                type="number"
                min={0}
                max={100}
                step={1}
                value={maxRiskScore}
                onChange={(e) => setMaxRiskScore(e.target.value)}
                placeholder="Max"
                aria-label="Maximum risk score"
                className="w-14 h-7 px-2 text-xs font-mono tabular-nums text-neutral-100 placeholder:text-neutral-600 bg-neutral-950 border border-neutral-800 rounded-sm focus:border-neutral-400 focus:outline-none"
              />
            </div>

            {/* Origin Filter */}
            <select
              value={originFilter}
              onChange={(e) => setOriginFilter(e.target.value as OriginFilter)}
              aria-label="Filter by origin"
              className="h-9 px-2.5 text-xs font-medium text-neutral-200 bg-black border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none cursor-pointer"
            >
              <option value="all">Origin: All</option>
              <option value="server">Origin: Server API</option>
              <option value="workspace">Origin: Workspace</option>
            </select>

            {/* Flagged Status Filter */}
            <select
              value={flaggedFilter}
              onChange={(e) =>
                setFlaggedFilter(e.target.value as 'all' | 'flagged' | 'non_flagged')
              }
              aria-label="Filter by flagged status"
              className="h-9 px-2.5 text-xs font-medium text-neutral-200 bg-black border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none cursor-pointer"
            >
              <option value="all">Flag: All</option>
              <option value="flagged">Flag: Flagged Only</option>
              <option value="non_flagged">Flag: Non-Flagged</option>
            </select>

            {/* Review Status Filter */}
            <select
              value={reviewFilter}
              onChange={(e) => setReviewFilter(e.target.value as ReviewFilter)}
              aria-label="Filter by compliance review status"
              className="h-9 px-2.5 text-xs font-medium text-neutral-200 bg-black border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none cursor-pointer"
            >
              <option value="all">Review: All</option>
              <option value="pending">Review: Pending</option>
              <option value="reviewed">Review: Reviewed</option>
              <option value="escalated">Review: Escalated</option>
            </select>

            {/* Chronological Sort */}
            <button
              type="button"
              onClick={() =>
                setSortOrder((prev) => (prev === 'newest' ? 'oldest' : 'newest'))
              }
              className="inline-flex items-center gap-1.5 h-9 px-3 text-xs font-medium text-neutral-200 bg-black border border-neutral-800 rounded-md hover:bg-neutral-900 whitespace-nowrap cursor-pointer"
            >
              <ArrowUpDown size={13} aria-hidden="true" />
              <span>{sortOrder === 'newest' ? 'Newest First' : 'Oldest First'}</span>
            </button>
          </div>

          {hasActiveFilters && (
            <div className="flex items-center gap-2.5 shrink-0">
              <span className="text-xs font-mono tabular-nums text-neutral-400">
                {filteredLogs.length} / {allLogs.length} matched
              </span>
              <button
                type="button"
                onClick={handleResetFilters}
                className="inline-flex items-center gap-1 h-8 px-2.5 text-xs font-medium text-neutral-200 bg-neutral-900 border border-neutral-800 rounded-md hover:bg-neutral-800 hover:text-white whitespace-nowrap cursor-pointer"
              >
                <X size={12} aria-hidden="true" />
                <span>Reset Filters</span>
              </button>
            </div>
          )}
        </div>
      </section>

      {serverError && (
        <div
          role="alert"
          className="px-4 py-2.5 bg-neutral-950 border border-red-900/80 rounded-lg text-xs text-red-400 flex items-center justify-between gap-3"
        >
          <span>Server ledger sync warning: {serverError} (showing workspace decisions)</span>
          <button
            type="button"
            onClick={() => void fetchServerDecisions(0)}
            className="text-neutral-200 hover:text-white font-medium whitespace-nowrap cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      {serverNextOffset !== null && (
        <div className="flex justify-center">
          <button
            type="button"
            disabled={loadingServer}
            onClick={() => void fetchServerDecisions(serverNextOffset)}
            className="px-4 py-2 text-xs font-medium text-neutral-200 bg-neutral-900 border border-neutral-800 rounded-md hover:bg-neutral-800 disabled:opacity-50 cursor-pointer"
          >
            {loadingServer ? 'Loading…' : 'Load older decisions'}
          </button>
        </div>
      )}

      {/* Main 2-Column Chronological Audit Ledger + Request Object Inspector */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Chronological History Table */}
        <section className="lg:col-span-7 bg-neutral-950 border border-neutral-800 rounded-lg overflow-hidden">
          <div className="px-5 py-3.5 border-b border-neutral-800 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-white">
                Chronological Decision History
              </h2>
              <p className="mt-0.5 text-xs text-neutral-400 font-mono tabular-nums">
                Showing {filteredLogs.length} of {allLogs.length} cases{serverTotal !== null ? ` (${serverTotal} saved on the server)` : ''} · Click any case or press ↑ / ↓ to review
                {lastSyncedAt
                  ? ` · Synced ${formatUtcTimestamp(lastSyncedAt).time}`
                  : ''}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3 text-xs">
              <button
                type="button"
                onClick={handleDownloadWorkspaceCsv}
                disabled={!canExportCsv || sortedWorkspaceLogs.length === 0}
                aria-disabled={!canExportCsv || sortedWorkspaceLogs.length === 0}
                title={
                  canExportCsv
                    ? `Download current workspace audit log history (${sortedWorkspaceLogs.length} ${sortedWorkspaceLogs.length === 1 ? 'record' : 'records'}) as CSV`
                    : 'Requires audit_logs:export_csv permission'
                }
                className={
                  canExportCsv
                    ? 'inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium text-neutral-100 bg-neutral-900 border border-neutral-700 rounded-md hover:bg-neutral-800 hover:border-neutral-500 disabled:opacity-40 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 cursor-pointer'
                    : 'inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium text-neutral-500 bg-neutral-900 border border-neutral-800 rounded-md cursor-not-allowed whitespace-nowrap shrink-0'
                }
              >
                {!canExportCsv ? (
                  <>
                    <Lock size={12} className="text-neutral-500" aria-hidden="true" />
                    <span>Download as CSV</span>
                  </>
                ) : downloadedWorkspaceCsvCount !== null ? (
                  <>
                    <Check size={12} className="text-emerald-400" aria-hidden="true" />
                    <span className="font-mono tabular-nums text-emerald-300">
                      Downloaded {downloadedWorkspaceCsvCount}{' '}
                      {downloadedWorkspaceCsvCount === 1 ? 'row' : 'rows'}
                    </span>
                  </>
                ) : (
                  <>
                    <Download size={12} aria-hidden="true" />
                    <span>Download as CSV</span>
                    <span className="font-mono text-[11px] text-neutral-400 tabular-nums">
                      ({sortedWorkspaceLogs.length})
                    </span>
                  </>
                )}
              </button>
              {canClearLogs && serverLogs.length > 0 && (
                <button
                  type="button"
                  disabled={clearingServer}
                  onClick={() => void handleClearServerLedger()}
                  className="inline-flex items-center gap-1 text-neutral-400 hover:text-red-400 disabled:opacity-40 whitespace-nowrap cursor-pointer"
                >
                  <Trash2 size={12} aria-hidden="true" />
                  <span>Clear API Ledger</span>
                </button>
              )}
              {canClearLogs && workspaceLogs.length > 0 && (
                <button
                  type="button"
                  onClick={onClearWorkspaceLogs}
                  className="text-neutral-400 hover:text-white whitespace-nowrap cursor-pointer"
                >
                  Clear Session
                </button>
              )}
            </div>
          </div>

          <div className="overflow-x-auto">
            {loadingServer && allLogs.length === 0 ? (
              <div className="p-5 space-y-2.5">
                {[0, 1, 2, 3, 4].map((n) => (
                  <div
                    key={n}
                    className="h-10 bg-neutral-900/70 rounded-md animate-pulse"
                  />
                ))}
              </div>
            ) : filteredLogs.length === 0 ? (
              <div className="px-6 py-12 text-center space-y-3">
                <p className="text-sm font-medium text-neutral-200">
                  {hasActiveFilters
                    ? 'No audit records match the current filters.'
                    : 'No decisions recorded yet.'}
                </p>
                <p className="text-xs text-neutral-500 max-w-md mx-auto">
                  {hasActiveFilters
                    ? 'Adjust your search terms or reset the decision and origin filters to inspect the complete chronological history.'
                    : 'Evaluate a return in the Live Simulator, run a Batch CLI job, or send a return event through the REST API or Event Hub to start capturing compliance records.'}
                </p>
                <div className="pt-1">
                  {hasActiveFilters ? (
                    <button
                      type="button"
                      onClick={handleResetFilters}
                      className="px-3.5 py-2 text-xs font-semibold text-black bg-white rounded-md hover:bg-neutral-200 whitespace-nowrap cursor-pointer"
                    >
                      Reset Filters
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={onOpenEvaluator}
                      className="px-3.5 py-2 text-xs font-semibold text-black bg-white rounded-md hover:bg-neutral-200 whitespace-nowrap cursor-pointer"
                    >
                      Evaluate First Return
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-neutral-800 text-xs font-medium text-neutral-400">
                    <th className="py-2.5 pl-5 pr-3 whitespace-nowrap">Timestamp (UTC)</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">Case &amp; Origin</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">Decision</th>
                    <th className="py-2.5 px-3 text-right whitespace-nowrap">Scores</th>
                    <th className="py-2.5 px-3 text-right whitespace-nowrap">Value</th>
                    <th className="py-2.5 pl-3 pr-5 text-right whitespace-nowrap">Case</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-800/70 text-xs">
                  {filteredLogs.map((entry) => {
                    const ts = formatUtcTimestamp(entry.scored_at);
                    const isSelected = selectedEntry?.decision_id === entry.decision_id;
                    const caseReview = reviews[entry.decision_id];
                    return (
                      <tr
                        key={entry.decision_id}
                        aria-selected={isSelected}
                        onClick={() => handleSelectCase(entry.decision_id, true)}
                        className={`cursor-pointer transition-colors ${
                          isSelected
                            ? 'bg-neutral-900 ring-1 ring-inset ring-neutral-700'
                            : 'hover:bg-neutral-900/60'
                        }`}
                      >
                        <td className="py-2.5 pl-5 pr-3 align-top whitespace-nowrap font-mono tabular-nums">
                          <div className="text-neutral-100">{ts.time}</div>
                          <div className="text-[11px] text-neutral-500">{ts.date}</div>
                        </td>
                        <td className="py-2.5 px-3 align-top">
                          <div className="flex items-center gap-1.5">
                            <span className="font-mono font-semibold text-white">
                              {entry.request_id}
                            </span>
                            <span className="text-neutral-700" aria-hidden="true">·</span>
                            <span className="text-neutral-400 truncate max-w-[120px]">
                              {entry.request.customer.customer_id}
                            </span>
                          </div>
                          <div className="mt-0.5 text-[11px] text-neutral-500 font-mono truncate max-w-[200px]">
                            {entry.origin === 'server' ? 'Server API' : 'Workspace'} · {entry.source}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 align-top whitespace-nowrap">
                          <DecisionLabel action={entry.decision.action} size="sm" />
                          {entry.decision.reason_code && (
                            <div className="mt-0.5 text-[11px] font-mono text-neutral-300 tabular-nums">
                              {entry.decision.reason_code.code}
                              {entry.decision.escalation_code && (
                                <span className="text-amber-400">
                                  {' '}· {entry.decision.escalation_code.code}
                                </span>
                              )}
                            </div>
                          )}
                          <div className="mt-0.5 text-[11px] font-mono tabular-nums text-neutral-500">
                            {entry.decision.signals.length} signal{entry.decision.signals.length === 1 ? '' : 's'}
                            {caseReview?.status === 'reviewed' && (
                              <span className="text-emerald-400 font-sans font-medium">
                                {' '}· Reviewed{caseReview.reason_code ? ` (${caseReview.reason_code})` : ''}
                              </span>
                            )}
                            {caseReview?.status === 'escalated' && (
                              <span className="text-amber-400 font-sans font-medium">
                                {' '}· Escalated{caseReview.reason_code ? ` (${caseReview.reason_code})` : ''}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 align-top text-right whitespace-nowrap font-mono tabular-nums">
                          <div className="font-semibold text-white">
                            {entry.decision.risk_score.toFixed(1)}
                            <span className="text-neutral-500 font-normal"> / 100</span>
                          </div>
                          <div className="mt-0.5 text-[11px] text-neutral-500">
                            Raw {entry.decision.raw_score} · C{entry.decision.domain_scores.core}/A
                            {entry.decision.domain_scores.return_abuse}/R
                            {entry.decision.domain_scores.refund_fraud}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 align-top text-right whitespace-nowrap font-mono tabular-nums text-neutral-200">
                          {formatCurrency(entry.decision.total_value)}
                        </td>
                        <td className="py-2.5 pl-3 pr-5 align-middle text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleSelectCase(entry.decision_id, true);
                            }}
                            aria-pressed={isSelected}
                            className={`inline-flex items-center justify-center px-2.5 py-1 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                              isSelected
                                ? 'bg-white text-black font-semibold'
                                : 'bg-black border border-neutral-800 text-neutral-200 hover:bg-neutral-800 hover:border-neutral-700'
                            }`}
                          >
                            {isSelected ? 'Reviewing' : 'Review'}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </section>

        {/* Right: Sticky Individual Case Review Dossier & Request Object Inspector */}
        <aside
          ref={dossierRef}
          aria-label="Selected case review dossier"
          className="lg:col-span-5 lg:sticky lg:top-6 bg-neutral-950 border border-neutral-800 rounded-lg divide-y divide-neutral-800 flex flex-col overflow-hidden"
        >
          {selectedEntry ? (
            <>
              {/* Quick Case Switcher & Sequential Stepper Bar */}
              <div className="px-5 py-3 bg-black/50 flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex items-center gap-2 min-w-0 flex-1">
                  <label htmlFor="audit-case-selector" className="sr-only">
                    Select individual case to review
                  </label>
                  <select
                    id="audit-case-selector"
                    value={selectedEntry.decision_id}
                    onChange={(e) => handleSelectCase(e.target.value, false)}
                    className="flex-1 min-w-0 h-8 px-2.5 text-xs font-mono text-white bg-neutral-900 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none cursor-pointer"
                  >
                    {filteredLogs.map((entry, idx) => {
                      const statusTag =
                        reviews[entry.decision_id]?.status === 'reviewed'
                          ? ' [Reviewed]'
                          : reviews[entry.decision_id]?.status === 'escalated'
                          ? ' [Escalated]'
                          : '';
                      return (
                        <option key={entry.decision_id} value={entry.decision_id}>
                          #{idx + 1} · {entry.request_id} · {entry.decision.action.toUpperCase()} ·{' '}
                          {entry.decision.risk_score.toFixed(1)}/100{statusTag}
                        </option>
                      );
                    })}
                  </select>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <span className="text-[11px] font-mono text-neutral-400 tabular-nums mr-1">
                    {selectedIndex + 1} / {filteredLogs.length}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleStepCase(-1)}
                    disabled={selectedIndex <= 0}
                    aria-label="Previous case"
                    title="Previous case (↑)"
                    className="inline-flex items-center justify-center w-8 h-8 text-neutral-200 bg-neutral-900 border border-neutral-800 rounded-md hover:bg-neutral-800 disabled:opacity-35 cursor-pointer"
                  >
                    <ChevronLeft size={14} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleStepCase(1)}
                    disabled={selectedIndex >= filteredLogs.length - 1}
                    aria-label="Next case"
                    title="Next case (↓)"
                    className="inline-flex items-center justify-center w-8 h-8 text-neutral-200 bg-neutral-900 border border-neutral-800 rounded-md hover:bg-neutral-800 disabled:opacity-35 cursor-pointer"
                  >
                    <ChevronRight size={14} aria-hidden="true" />
                  </button>
                </div>
              </div>

              {/* Audit Identity, Case Actions & Timestamp */}
              <div className="p-5 space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-neutral-400">
                      Case Review Dossier
                    </p>
                    <h3 className="mt-0.5 font-mono text-base font-semibold text-white truncate">
                      {selectedEntry.request_id}
                    </h3>
                    <p className="mt-0.5 font-mono text-[11px] text-neutral-500 break-all">
                      {selectedEntry.decision_id}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    {onInspectInQueue && (
                      <button
                        type="button"
                        onClick={() => onInspectInQueue(selectedEntry.request)}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold text-black bg-white rounded-md hover:bg-neutral-200 whitespace-nowrap cursor-pointer"
                      >
                        <ExternalLink size={12} aria-hidden="true" />
                        <span>Open in Queue</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onSimulateRequest(selectedEntry.request)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-neutral-100 bg-neutral-900 border border-neutral-700 rounded-md hover:bg-neutral-800 whitespace-nowrap cursor-pointer"
                    >
                      <SlidersHorizontal size={12} aria-hidden="true" />
                      <span>Replay</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleExportSingleCase}
                      title="Download this single case as JSON"
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-neutral-200 bg-neutral-900 border border-neutral-800 rounded-md hover:bg-neutral-800 whitespace-nowrap cursor-pointer"
                    >
                      <Download size={12} aria-hidden="true" />
                      <span>Export</span>
                    </button>
                  </div>
                </div>

                {/* Compliance Review Disposition Controls */}
                <div className="pt-2.5 border-t border-neutral-800/80 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-medium text-neutral-400">
                      Review Disposition
                    </span>
                    <div
                      className="flex items-center gap-1 p-0.5 bg-neutral-900 border border-neutral-800 rounded-md"
                      role="group"
                      aria-label="Case compliance review status"
                    >
                      <button
                        type="button"
                        onClick={() =>
                          handleUpdateReviewStatus(
                            selectedEntry.decision_id,
                            'pending',
                            selectedEntry
                          )
                        }
                        className={`px-2 py-1 text-[11px] font-medium rounded-sm transition-colors whitespace-nowrap cursor-pointer ${
                          selectedReview.status === 'pending'
                            ? 'bg-neutral-700 text-white'
                            : 'text-neutral-400 hover:text-white'
                        }`}
                      >
                        Pending
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          handleUpdateReviewStatus(
                            selectedEntry.decision_id,
                            'reviewed',
                            selectedEntry
                          )
                        }
                        className={`inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-sm transition-colors whitespace-nowrap cursor-pointer ${
                          selectedReview.status === 'reviewed'
                            ? 'bg-white text-black font-semibold'
                            : 'text-neutral-400 hover:text-emerald-400'
                        }`}
                      >
                        <CheckCircle2 size={11} aria-hidden="true" />
                        <span>Reviewed</span>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          handleUpdateReviewStatus(
                            selectedEntry.decision_id,
                            'escalated',
                            selectedEntry
                          )
                        }
                        className={`inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-sm transition-colors whitespace-nowrap cursor-pointer ${
                          selectedReview.status === 'escalated'
                            ? 'bg-amber-400 text-black font-semibold'
                            : 'text-neutral-400 hover:text-amber-400'
                        }`}
                      >
                        <Flag size={11} aria-hidden="true" />
                        <span>Escalate</span>
                      </button>
                    </div>
                  </div>

                  {/* Disposition Reason Code Selector */}
                  <div className="flex items-center gap-2">
                    <label
                      htmlFor="audit-review-reason-code"
                      className="text-[11px] text-neutral-500 whitespace-nowrap shrink-0"
                    >
                      Disposition Code
                    </label>
                    <select
                      id="audit-review-reason-code"
                      value={selectedReview.reason_code ?? ''}
                      onChange={(e) =>
                        handleUpdateReviewReasonCode(
                          selectedEntry.decision_id,
                          e.target.value
                        )
                      }
                      className="flex-1 min-w-0 h-8 px-2 text-xs font-mono text-neutral-100 bg-black border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none cursor-pointer"
                    >
                      <option value="">Auto (Engine: {selectedEntry.decision.reason_code?.code ?? 'N/A'})</option>
                      <optgroup label="Escalate (ESC-3xx)">
                        {REASON_CODES_BY_CATEGORY.escalate.map((rc) => (
                          <option key={rc.code} value={rc.code}>
                            {rc.code} — {rc.label}
                          </option>
                        ))}
                      </optgroup>
                      <optgroup label="Review (REV-1xx)">
                        {REASON_CODES_BY_CATEGORY.review.map((rc) => (
                          <option key={rc.code} value={rc.code}>
                            {rc.code} — {rc.label}
                          </option>
                        ))}
                      </optgroup>
                      <optgroup label="Approve (APR-0xx)">
                        {REASON_CODES_BY_CATEGORY.approve.map((rc) => (
                          <option key={rc.code} value={rc.code}>
                            {rc.code} — {rc.label}
                          </option>
                        ))}
                      </optgroup>
                      <optgroup label="Deny (DEN-2xx)">
                        {REASON_CODES_BY_CATEGORY.deny.map((rc) => (
                          <option key={rc.code} value={rc.code}>
                            {rc.code} — {rc.label}
                          </option>
                        ))}
                      </optgroup>
                    </select>
                  </div>
                  {selectedReview.reason_code && REASON_CODE_CATALOG[selectedReview.reason_code] && (
                    <p className="text-[11px] text-neutral-400">
                      {REASON_CODE_CATALOG[selectedReview.reason_code].description}
                    </p>
                  )}

                  <input
                    type="text"
                    value={selectedReview.note}
                    onChange={(e) =>
                      handleUpdateReviewNote(selectedEntry.decision_id, e.target.value)
                    }
                    placeholder="Add compliance review note for this case…"
                    aria-label="Compliance review note"
                    className="w-full h-8 px-2.5 text-xs bg-black text-neutral-100 placeholder:text-neutral-600 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                  />
                </div>

                <dl className="grid grid-cols-2 gap-x-4 gap-y-2 pt-2.5 border-t border-neutral-800/80 text-xs">
                  <div>
                    <dt className="text-neutral-500">Timestamp (ISO-8601 UTC)</dt>
                    <dd className="mt-0.5 font-mono text-neutral-100 tabular-nums break-all">
                      {selectedEntry.scored_at}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-neutral-500">Origin &amp; Channel</dt>
                    <dd className="mt-0.5 font-mono text-neutral-200 truncate">
                      {selectedEntry.origin === 'server' ? 'Server API' : 'Workspace'} ·{' '}
                      {selectedEntry.source}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-neutral-500">Execution Path</dt>
                    <dd className="mt-0.5 font-mono text-neutral-300 truncate" title={selectedEntry.endpoint}>
                      {selectedEntry.endpoint}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-neutral-500">Latency / Gate</dt>
                    <dd className="mt-0.5 font-mono tabular-nums text-neutral-300">
                      {selectedEntry.latency_ms !== null
                        ? `${selectedEntry.latency_ms.toFixed(2)} ms`
                        : '—'}{' '}
                      · {formatRefundGateLabel(selectedEntry.decision.recommended_refund_gate)}
                    </dd>
                  </div>
                </dl>
              </div>

              {/* Calculated Scores Breakdown */}
              <div className="p-5 space-y-3.5">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <p className="text-xs font-medium text-neutral-400">Calculated Decision</p>
                    <div className="mt-1">
                      <DecisionLabel action={selectedEntry.decision.action} size="lg" />
                    </div>
                    {selectedEntry.decision.reason_code && (
                      <div className="mt-1 text-xs">
                        <span className="font-mono font-semibold text-white">
                          {selectedEntry.decision.reason_code.code}
                        </span>
                        <span className="text-neutral-600"> · </span>
                        <span className="text-neutral-300">
                          {selectedEntry.decision.reason_code.label}
                        </span>
                        {selectedEntry.decision.escalation_code && (
                          <div className="mt-0.5 text-[11px]">
                            <span className="font-mono font-semibold text-amber-400">
                              {selectedEntry.decision.escalation_code.code}
                            </span>
                            <span className="text-neutral-600"> · </span>
                            <span className="text-neutral-400">
                              {selectedEntry.decision.escalation_code.label}
                            </span>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                  <div className="text-right">
                    <p className="text-xs font-medium text-neutral-400">Risk Score</p>
                    <div className="mt-0.5 font-mono text-2xl font-semibold text-white tabular-nums leading-none">
                      {selectedEntry.decision.risk_score.toFixed(1)}
                      <span className="text-xs font-normal text-neutral-500"> / 100</span>
                    </div>
                  </div>
                </div>

                <RiskRuler
                  score={selectedEntry.decision.risk_score}
                  manualReviewThreshold={
                    selectedEntry.policy_thresholds?.manual_review ??
                    config.manualReviewThreshold
                  }
                  denyThreshold={
                    selectedEntry.policy_thresholds?.deny ?? config.denyThreshold
                  }
                />

                <div className="grid grid-cols-4 gap-2 pt-1 text-xs font-mono tabular-nums">
                  <div>
                    <div className="text-[11px] font-sans text-neutral-500">Raw Score</div>
                    <div className="mt-0.5 font-semibold text-white">
                      {selectedEntry.decision.raw_score} pts
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] font-sans text-neutral-500">Core</div>
                    <div className="mt-0.5 font-semibold text-neutral-200">
                      +{selectedEntry.decision.domain_scores.core}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] font-sans text-neutral-500">Return Abuse</div>
                    <div className="mt-0.5 font-semibold text-amber-400">
                      +{selectedEntry.decision.domain_scores.return_abuse}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] font-sans text-neutral-500">Refund Fraud</div>
                    <div className="mt-0.5 font-semibold text-red-400">
                      +{selectedEntry.decision.domain_scores.refund_fraud}
                    </div>
                  </div>
                </div>

                {/* Triggered Signals */}
                <div className="pt-3 border-t border-neutral-800/80">
                  <div className="text-xs font-semibold text-white mb-2">
                    Triggered Signals ({selectedEntry.decision.signals.length})
                  </div>
                  {selectedEntry.decision.signals.length === 0 ? (
                    <p className="text-xs text-neutral-500">
                      No risk signals triggered (0.0 risk score).
                    </p>
                  ) : (
                    <div className="divide-y divide-neutral-800/70 max-h-44 overflow-y-auto pr-1">
                      {selectedEntry.decision.signals.map((sig) => (
                        <div
                          key={`${sig.name}-${sig.points}`}
                          className="py-2 first:pt-0 last:pb-0 flex items-start justify-between gap-3 text-xs"
                        >
                          <div className="min-w-0">
                            <div className="font-mono font-medium text-neutral-100">
                              {sig.name}{' '}
                              <span className="font-sans text-[11px] text-neutral-500">
                                · {formatDomainLabel(sig.domain)}
                              </span>
                            </div>
                            <div className="text-neutral-400 mt-0.5">{sig.detail}</div>
                          </div>
                          <span className="font-mono font-semibold text-white tabular-nums shrink-0">
                            +{sig.points}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Request Object & Compliance Payload Inspector */}
              <div className="p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1 p-1 bg-neutral-900 border border-neutral-800 rounded-md">
                    {(
                      [
                        { id: 'request_json', label: 'Request Object' },
                        { id: 'structured', label: 'Summary' },
                        { id: 'full_record', label: 'Full Record' },
                      ] as const
                    ).map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setInspectorTab(tab.id)}
                        className={`px-2.5 py-1 text-[11px] font-medium rounded-sm transition-colors whitespace-nowrap cursor-pointer ${
                          inspectorTab === tab.id
                            ? 'bg-white text-black'
                            : 'text-neutral-400 hover:text-white'
                        }`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>

                  <button
                    type="button"
                    onClick={() =>
                      void handleCopyJson(
                        inspectorTab === 'full_record' ? 'record' : 'request'
                      )
                    }
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-neutral-200 bg-neutral-900 border border-neutral-800 rounded-md hover:bg-neutral-800 whitespace-nowrap cursor-pointer"
                  >
                    {copiedType !== null ? (
                      <>
                        <Check size={12} className="text-emerald-400" aria-hidden="true" />
                        <span>Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy size={12} aria-hidden="true" />
                        <span>
                          {inspectorTab === 'full_record' ? 'Copy Record' : 'Copy Request'}
                        </span>
                      </>
                    )}
                  </button>
                </div>

                {inspectorTab === 'structured' ? (
                  <div className="space-y-3 text-xs">
                    <dl className="grid grid-cols-2 gap-x-4 gap-y-2">
                      <div>
                        <dt className="text-neutral-500">Customer</dt>
                        <dd className="mt-0.5 text-neutral-100 font-mono">
                          {selectedEntry.request.customer.customer_id}
                        </dd>
                        <dd className="text-neutral-400 break-all">
                          {selectedEntry.request.customer.email}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-neutral-500">Account History</dt>
                        <dd className="mt-0.5 font-mono tabular-nums text-neutral-200">
                          {selectedEntry.request.customer.lifetime_returns} returns /{' '}
                          {selectedEntry.request.customer.lifetime_orders} orders
                        </dd>
                        <dd className="font-mono tabular-nums text-neutral-400">
                          {selectedEntry.request.customer.prior_fraud_flags} prior fraud flags
                        </dd>
                      </div>
                      <div>
                        <dt className="text-neutral-500">Return Reason</dt>
                        <dd className="mt-0.5 text-neutral-100">
                          {formatReasonLabel(selectedEntry.request.reason)}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-neutral-500">Condition</dt>
                        <dd className="mt-0.5 text-neutral-200">
                          {selectedEntry.request.opened ? 'Opened' : 'Unopened'} ·{' '}
                          {selectedEntry.request.original_packaging
                            ? 'Original packaging'
                            : 'Missing packaging'}
                        </dd>
                      </div>
                    </dl>

                    <div className="pt-2 border-t border-neutral-800/80">
                      <div className="text-neutral-400 font-medium mb-1.5">
                        Items ({selectedEntry.request.items.length})
                      </div>
                      <div className="divide-y divide-neutral-800/70">
                        {selectedEntry.request.items.map((item, idx) => (
                          <div
                            key={`${item.sku}-${idx}`}
                            className="py-1.5 flex items-center justify-between gap-2"
                          >
                            <div className="min-w-0">
                              <span className="font-mono text-neutral-300">{item.sku}</span>
                              <span className="text-neutral-600"> · </span>
                              <span className="text-neutral-100">{item.name}</span>
                              <span className="text-neutral-500"> ({item.category})</span>
                            </div>
                            <span className="font-mono tabular-nums text-neutral-200 shrink-0">
                              {formatCurrency(item.unit_price * (item.quantity ?? 1))}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                ) : (
                  <pre className="p-3.5 bg-black border border-neutral-800 rounded-md font-mono text-[11px] leading-relaxed text-neutral-300 max-h-[340px] overflow-auto">
                    {JSON.stringify(
                      inspectorTab === 'request_json'
                        ? selectedEntry.request
                        : selectedEntry,
                      null,
                      2
                    )}
                  </pre>
                )}
              </div>
            </>
          ) : (
            <div className="p-8 text-center text-xs text-neutral-500">
              Select a decision from the chronological history to inspect its timestamp, calculated scores, and full request object.
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
