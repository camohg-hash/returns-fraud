import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { copyText } from '../copyText';
import {
  AlertTriangle,
  Bell,
  Bookmark,
  Check,
  CheckCircle2,
  Code2,
  Copy,
  Download,
  Loader2,
  Mail,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Send,
  ShieldCheck,
  Trash2,
  Wrench,
  XCircle,
} from 'lucide-react';
import {
  AutomatedMitigationRule,
  DEFAULT_MITIGATION_RULES,
  DEFAULT_RULE_CONFIG,
  Decision,
  MITIGATION_ACTION_METADATA,
  MitigationActionType,
  MitigationTriggerType,
  REASON_CODES_BY_CATEGORY,
  ReasonCodeCategory,
  RuleConfig,
  SIGNAL_METADATA,
  SignalDomain,
  SignalName,
} from '../engine/models';
import { formatDomainLabel, formatReasonCodeCategory } from '../engine/agent';
import {
  BUILT_IN_POLICY_TEMPLATES,
  FraudPolicyTemplate,
  configsMatch,
  deepCloneRuleConfig,
  loadCustomPolicyTemplates,
  saveCustomPolicyTemplates,
} from '../engine/policyTemplates';
import {
  detectRuleConflicts,
  resolveAllRuleConflicts,
} from '../engine/ruleConflictDetector';
import { runFraudAgentTestSuite } from '../engine/testSuite';
import { useToast } from '../toast';
import { RulesSavePanel } from './RulesSavePanel';

interface DenyEmailWebhook {
  id: string;
  name: string;
  webhook_url: string;
  recipients: string[];
  min_risk_score: number;
  include_payload_details: boolean;
  enabled: boolean;
  created_at: string;
  last_triggered_at: string | null;
  last_status: 'never' | 'delivered' | 'failed';
  delivery_count: number;
}

interface DenyAlertDelivery {
  delivery_id: string;
  webhook_id: string;
  webhook_name: string;
  webhook_url: string;
  recipients: string[];
  request_id: string;
  risk_score: number;
  total_value: number;
  is_test: boolean;
  sent_at: string;
  status: 'delivered' | 'failed';
  http_status: number | null;
  latency_ms: number;
  error: string | null;
}

interface RulesAndTestsViewProps {
  config: RuleConfig;
  authToken?: string | null;
  onChangeConfig: (next: RuleConfig) => void;
  onResetConfig: () => void;
  isDefaultConfig: boolean;
  evaluatedDecisions?: Decision[];
  scopeId?: string;
  scopeLabel?: string;
  canEdit?: boolean;
  onLoadSavedPolicy?: (next: RuleConfig) => void;
}

async function callConsoleApi<T>(params: {
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  path: string;
  body?: unknown;
  authToken?: string | null;
}): Promise<{ ok: boolean; status: number; data: T }> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Requested-With': 'ReturnsFraudConsole',
  };
  if (params.authToken) {
    headers.Authorization = `Bearer ${params.authToken}`;
  }
  const resp = await fetch('/api/console/try', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      method: params.method,
      path: params.path,
      body: params.body,
      sourceHeader: 'rules-alert-config',
    }),
  });
  const data = (await resp.json().catch(() => ({}))) as T;
  return { ok: resp.ok, status: resp.status, data };
}

function extractApiError(data: unknown, fallback: string): string {
  if (data && typeof data === 'object') {
    const obj = data as { error?: unknown };
    if (typeof obj.error === 'string' && obj.error.trim()) return obj.error;
    if (obj.error && typeof obj.error === 'object') {
      const msg = (obj.error as { message?: unknown }).message;
      if (typeof msg === 'string' && msg.trim()) return msg;
    }
  }
  return fallback;
}

function formatShortTime(iso: string | null): string {
  if (!iso) return 'Never';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function RulesAndTestsView({
  config,
  authToken,
  onChangeConfig,
  onResetConfig,
  isDefaultConfig,
  evaluatedDecisions = [],
  scopeId = 'global',
  scopeLabel = 'All shops (default rules)',
  canEdit = false,
  onLoadSavedPolicy,
}: RulesAndTestsViewProps) {
  const [testMode, setTestMode] = useState<'default' | 'active'>('default');
  const [domainFilter, setDomainFilter] = useState<'all' | SignalDomain>('all');
  const [reasonCategoryFilter, setReasonCategoryFilter] = useState<'all' | ReasonCodeCategory>('all');
  const [runCounter, setRunCounter] = useState(1);

  // Fraud Policy Templates (saved on the server) state
  const [customTemplates, setCustomTemplates] = useState<FraudPolicyTemplate[]>([]);
  useEffect(() => {
    let cancelled = false;
    void loadCustomPolicyTemplates().then((loaded) => {
      if (!cancelled) setCustomTemplates(loaded);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  const [templateFilter, setTemplateFilter] = useState<'all' | 'custom' | 'builtin'>('all');
  const [templateName, setTemplateName] = useState('');
  const [templateDescription, setTemplateDescription] = useState('');
  const [templateNotice, setTemplateNotice] = useState<string | null>(null);
  useToast(templateNotice, 'success');
  const [templateError, setTemplateError] = useState<string | null>(null);
  useToast(templateError, 'error');

  const allTemplates = useMemo(
    () => [...customTemplates, ...BUILT_IN_POLICY_TEMPLATES],
    [customTemplates]
  );

  const visibleTemplates = useMemo(() => {
    if (templateFilter === 'custom') return customTemplates;
    if (templateFilter === 'builtin') return BUILT_IN_POLICY_TEMPLATES;
    return allTemplates;
  }, [allTemplates, customTemplates, templateFilter]);

  const activeTemplateMatch = useMemo(
    () => allTemplates.find((tpl) => configsMatch(tpl.config, config)) ?? null,
    [allTemplates, config]
  );

  const conflictReport = useMemo(() => detectRuleConflicts(config), [config]);
  const hasFixableConflicts = useMemo(
    () => conflictReport.conflicts.some((c) => typeof c.resolve === 'function'),
    [conflictReport.conflicts]
  );

  const handleSaveTemplate = async (e: FormEvent) => {
    e.preventDefault();
    setTemplateError(null);
    setTemplateNotice(null);

    const trimmedName = templateName.trim();
    if (!trimmedName) {
      setTemplateError('Enter a name for this fraud policy template.');
      return;
    }

    const trimmedDesc = templateDescription.trim();
    const nowIso = new Date().toISOString();
    const existingIdx = customTemplates.findIndex(
      (t) => t.name.toLowerCase() === trimmedName.toLowerCase()
    );

    let nextTemplates: FraudPolicyTemplate[];
    let actionVerb: 'Updated' | 'Saved';

    if (existingIdx >= 0) {
      actionVerb = 'Updated';
      const existing = customTemplates[existingIdx];
      const updated: FraudPolicyTemplate = {
        ...existing,
        name: trimmedName,
        description: trimmedDesc || existing.description,
        savedAt: nowIso,
        config: deepCloneRuleConfig(config),
      };
      nextTemplates = [
        updated,
        ...customTemplates.filter((_, idx) => idx !== existingIdx),
      ];
    } else {
      actionVerb = 'Saved';
      const created: FraudPolicyTemplate = {
        id: `tpl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        name: trimmedName,
        description:
          trimmedDesc ||
          `Thresholds ${config.manualReviewThreshold}/${config.denyThreshold}, high-value $${config.highValueThreshold}, ${config.automatedMitigations.filter((m) => m.enabled).length} active mitigation rules.`,
        builtIn: false,
        savedAt: nowIso,
        config: deepCloneRuleConfig(config),
      };
      nextTemplates = [created, ...customTemplates];
    }

    const persisted = await saveCustomPolicyTemplates(nextTemplates);
    if (!persisted) {
      setTemplateError('Could not save the template on the server. Nothing was changed.');
      return;
    }
    setCustomTemplates(nextTemplates);
    setTemplateName('');
    setTemplateDescription('');
    setTemplateNotice(`${actionVerb} fraud policy template "${trimmedName}".`);
  };

  const handleLoadTemplate = (tpl: FraudPolicyTemplate) => {
    setTemplateError(null);
    onChangeConfig(deepCloneRuleConfig(tpl.config));
    setTemplateNotice(
      `Loaded "${tpl.name}" (Review ≥ ${tpl.config.manualReviewThreshold}, Deny ≥ ${tpl.config.denyThreshold}). Queue re-evaluated immediately.`
    );
  };

  const handleOverwriteTemplate = async (tpl: FraudPolicyTemplate) => {
    if (tpl.builtIn) return;
    setTemplateError(null);
    const updated: FraudPolicyTemplate = {
      ...tpl,
      savedAt: new Date().toISOString(),
      config: deepCloneRuleConfig(config),
    };
    const nextTemplates = [
      updated,
      ...customTemplates.filter((item) => item.id !== tpl.id),
    ];
    if (!(await saveCustomPolicyTemplates(nextTemplates))) {
      setTemplateError('Could not save the template on the server. Nothing was changed.');
      return;
    }
    setCustomTemplates(nextTemplates);
    setTemplateNotice(`Overwrote "${tpl.name}" with the current active scoring policy.`);
  };

  const handleDeleteTemplate = async (tpl: FraudPolicyTemplate) => {
    if (tpl.builtIn) return;
    setTemplateError(null);
    const nextTemplates = customTemplates.filter((item) => item.id !== tpl.id);
    if (!(await saveCustomPolicyTemplates(nextTemplates))) {
      setTemplateError('Could not delete the template on the server. Nothing was changed.');
      return;
    }
    setCustomTemplates(nextTemplates);
    setTemplateNotice(`Deleted saved policy template "${tpl.name}".`);
  };

  // Automated Mitigation Actions state
  const [mitName, setMitName] = useState('');
  const [mitTriggerType, setMitTriggerType] = useState<MitigationTriggerType>('signal');
  const [mitSignal, setMitSignal] = useState<SignalName>('bracketing_abuse');
  const [mitDomain, setMitDomain] = useState<SignalDomain>('return_abuse');
  const [mitMinScore, setMitMinScore] = useState<number>(15);
  const [mitMaxScore, setMitMaxScore] = useState<number>(64);
  const [mitActionType, setMitActionType] = useState<MitigationActionType>('restocking_delay');
  const [mitDelayDays, setMitDelayDays] = useState<number>(5);
  const [mitPartialPct, setMitPartialPct] = useState<number>(75);
  const [mitBypassReview, setMitBypassReview] = useState<boolean>(true);
  const [mitNotice, setMitNotice] = useState<string | null>(null);
  useToast(mitNotice, 'success');
  const [mitError, setMitError] = useState<string | null>(null);
  useToast(mitError, 'error');

  const mitigationMatchCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const dec of evaluatedDecisions) {
      for (const m of dec.automated_mitigations ?? []) {
        counts[m.rule_id] = (counts[m.rule_id] ?? 0) + 1;
      }
    }
    return counts;
  }, [evaluatedDecisions]);

  const activeMitigationCount = useMemo(
    () => config.automatedMitigations.filter((r) => r.enabled).length,
    [config.automatedMitigations]
  );

  const totalMitigatedCases = useMemo(
    () => evaluatedDecisions.filter((d) => (d.automated_mitigations?.length ?? 0) > 0).length,
    [evaluatedDecisions]
  );

  const handleAddMitigationRule = (e: FormEvent) => {
    e.preventDefault();
    setMitError(null);
    setMitNotice(null);

    const trimmed = mitName.trim();
    const actionMeta = MITIGATION_ACTION_METADATA[mitActionType];
    const resolvedName =
      trimmed ||
      (mitTriggerType === 'signal'
        ? `${actionMeta.shortLabel} on ${SIGNAL_METADATA[mitSignal].label}`
        : mitTriggerType === 'domain'
          ? `${actionMeta.shortLabel} on ${formatDomainLabel(mitDomain)}`
          : `${actionMeta.shortLabel} (Risk ${mitMinScore}–${mitMaxScore})`);

    if (mitTriggerType === 'risk_band' && mitMaxScore < mitMinScore) {
      setMitError('Max risk score must be greater than or equal to Min risk score.');
      return;
    }

    const newRule: AutomatedMitigationRule = {
      id: `mit_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      name: resolvedName,
      enabled: true,
      triggerType: mitTriggerType,
      signal: mitTriggerType === 'signal' ? mitSignal : undefined,
      domain: mitTriggerType === 'domain' ? mitDomain : undefined,
      minRiskScore: Math.max(0, Math.min(100, Math.round(mitMinScore) || 0)),
      maxRiskScore:
        mitTriggerType === 'risk_band'
          ? Math.max(mitMinScore, Math.min(100, Math.round(mitMaxScore) || 100))
          : undefined,
      actionType: mitActionType,
      restockingDelayDays:
        mitActionType === 'restocking_delay'
          ? Math.max(1, Math.min(60, Math.round(mitDelayDays) || 5))
          : undefined,
      partialRefundPct:
        mitActionType === 'partial_refund'
          ? Math.max(1, Math.min(99, Math.round(mitPartialPct) || 75))
          : undefined,
      bypassManualReview: mitBypassReview,
    };

    onChangeConfig({
      ...config,
      automatedMitigations: [newRule, ...config.automatedMitigations],
    });
    setMitName('');
    setMitNotice(`Added automated mitigation "${newRule.name}".`);
  };

  const handleAddPresetMitigation = (preset: Omit<AutomatedMitigationRule, 'id'>) => {
    setMitError(null);
    const id = `mit_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    onChangeConfig({
      ...config,
      automatedMitigations: [{ id, ...preset }, ...config.automatedMitigations],
    });
    setMitNotice(`Added preset mitigation "${preset.name}".`);
  };

  const updateMitigationRule = (
    ruleId: string,
    patch: Partial<AutomatedMitigationRule>
  ) => {
    onChangeConfig({
      ...config,
      automatedMitigations: config.automatedMitigations.map((r) =>
        r.id === ruleId ? { ...r, ...patch } : r
      ),
    });
  };

  const deleteMitigationRule = (ruleId: string, name: string) => {
    onChangeConfig({
      ...config,
      automatedMitigations: config.automatedMitigations.filter((r) => r.id !== ruleId),
    });
    setMitNotice(`Removed mitigation rule "${name}".`);
  };

  const resetDefaultMitigations = () => {
    onChangeConfig({
      ...config,
      automatedMitigations: DEFAULT_MITIGATION_RULES.map((r) => ({ ...r })),
    });
    setMitNotice('Restored default automated mitigation rules.');
  };

  // DENY Email Webhooks state
  const [webhooks, setWebhooks] = useState<DenyEmailWebhook[]>([]);
  const [deliveries, setDeliveries] = useState<DenyAlertDelivery[]>([]);
  const [loadingWebhooks, setLoadingWebhooks] = useState(true);
  const [submittingWebhook, setSubmittingWebhook] = useState(false);
  const [testingWebhookId, setTestingWebhookId] = useState<string | null>(null);
  const [togglingWebhookId, setTogglingWebhookId] = useState<string | null>(null);
  const [deletingWebhookId, setDeletingWebhookId] = useState<string | null>(null);
  const [showSchemaPreview, setShowSchemaPreview] = useState(false);
  const [copiedPayload, setCopiedPayload] = useState(false);

  const [formName, setFormName] = useState('');
  const [formUrl, setFormUrl] = useState('');
  const [formRecipients, setFormRecipients] = useState('');
  const [formMinScore, setFormMinScore] = useState<number>(config.denyThreshold);
  const [formIncludeDetails, setFormIncludeDetails] = useState(true);
  const [minScoreTouched, setMinScoreTouched] = useState(false);

  const [webhookError, setWebhookError] = useState<string | null>(null);
  useToast(webhookError, 'error');
  const [webhookNotice, setWebhookNotice] = useState<string | null>(null);
  useToast(webhookNotice, 'success');

  useEffect(() => {
    if (!minScoreTouched) {
      setFormMinScore(config.denyThreshold);
    }
  }, [config.denyThreshold, minScoreTouched]);

  const loadWebhooks = useCallback(async () => {
    setLoadingWebhooks(true);
    try {
      const res = await callConsoleApi<{
        webhooks?: DenyEmailWebhook[];
        deliveries?: DenyAlertDelivery[];
        error?: unknown;
      }>({
        method: 'GET',
        path: '/api/v1/alerts/webhooks',
        authToken,
      });
      if (res.ok) {
        setWebhooks(Array.isArray(res.data.webhooks) ? res.data.webhooks : []);
        setDeliveries(Array.isArray(res.data.deliveries) ? res.data.deliveries : []);
      } else {
        setWebhookError(extractApiError(res.data, 'Unable to load DENY email webhooks.'));
      }
    } catch {
      setWebhookError('Unable to reach the alert webhook service.');
    } finally {
      setLoadingWebhooks(false);
    }
  }, [authToken]);

  useEffect(() => {
    void loadWebhooks();
  }, [loadWebhooks]);

  const handleCreateWebhook = async (e: FormEvent) => {
    e.preventDefault();
    setWebhookError(null);
    setWebhookNotice(null);

    const trimmedName = formName.trim();
    const trimmedUrl = formUrl.trim();
    const trimmedRecipients = formRecipients.trim();

    if (!trimmedName) {
      setWebhookError('Enter a label for this email webhook.');
      return;
    }
    if (!trimmedRecipients) {
      setWebhookError('Enter at least one alert email recipient.');
      return;
    }
    if (!trimmedUrl.startsWith('https://')) {
      setWebhookError('Webhook URL must start with https://.');
      return;
    }

    setSubmittingWebhook(true);
    try {
      const res = await callConsoleApi<{
        ok?: boolean;
        webhook?: DenyEmailWebhook;
        error?: unknown;
      }>({
        method: 'POST',
        path: '/api/v1/alerts/webhooks',
        authToken,
        body: {
          name: trimmedName,
          webhook_url: trimmedUrl,
          recipients: trimmedRecipients,
          min_risk_score: formMinScore,
          include_payload_details: formIncludeDetails,
          enabled: true,
        },
      });
      if (!res.ok || !res.data.webhook) {
        setWebhookError(extractApiError(res.data, 'Could not create email webhook.'));
        return;
      }
      setWebhooks((prev) => [res.data.webhook!, ...prev]);
      setFormName('');
      setFormUrl('');
      setFormRecipients('');
      setMinScoreTouched(false);
      setFormMinScore(config.denyThreshold);
      setWebhookNotice(`Added DENY email webhook "${res.data.webhook.name}".`);
    } catch {
      setWebhookError('Network error while saving email webhook.');
    } finally {
      setSubmittingWebhook(false);
    }
  };

  const handleToggleWebhook = async (webhook: DenyEmailWebhook) => {
    setWebhookError(null);
    setWebhookNotice(null);
    setTogglingWebhookId(webhook.id);
    try {
      const res = await callConsoleApi<{ ok?: boolean; webhook?: DenyEmailWebhook; error?: unknown }>({
        method: 'PATCH',
        path: `/api/v1/alerts/webhooks/${encodeURIComponent(webhook.id)}`,
        authToken,
        body: { enabled: !webhook.enabled },
      });
      if (!res.ok || !res.data.webhook) {
        setWebhookError(extractApiError(res.data, 'Failed to update webhook status.'));
        return;
      }
      setWebhooks((prev) =>
        prev.map((item) => (item.id === webhook.id ? res.data.webhook! : item))
      );
      setWebhookNotice(
        res.data.webhook.enabled
          ? `Resumed DENY alerts for "${res.data.webhook.name}".`
          : `Paused DENY alerts for "${res.data.webhook.name}".`
      );
    } catch {
      setWebhookError('Network error while updating webhook.');
    } finally {
      setTogglingWebhookId(null);
    }
  };

  const handleTestWebhook = async (webhook: DenyEmailWebhook) => {
    setWebhookError(null);
    setWebhookNotice(null);
    setTestingWebhookId(webhook.id);
    try {
      const res = await callConsoleApi<{
        ok?: boolean;
        delivery?: DenyAlertDelivery;
        webhook?: DenyEmailWebhook;
        error?: unknown;
      }>({
        method: 'POST',
        path: `/api/v1/alerts/webhooks/${encodeURIComponent(webhook.id)}/test`,
        authToken,
      });
      if (res.data.webhook) {
        setWebhooks((prev) =>
          prev.map((item) => (item.id === webhook.id ? res.data.webhook! : item))
        );
      }
      if (res.data.delivery) {
        setDeliveries((prev) => [res.data.delivery!, ...prev].slice(0, 50));
        if (res.data.delivery.status === 'delivered') {
          setWebhookNotice(
            `Test DENY alert delivered to "${webhook.name}" (HTTP ${res.data.delivery.http_status} in ${res.data.delivery.latency_ms} ms).`
          );
        } else {
          setWebhookError(
            `Test delivery to "${webhook.name}" failed: ${res.data.delivery.error ?? 'Unknown error'}`
          );
        }
      } else if (!res.ok) {
        setWebhookError(extractApiError(res.data, 'Failed to dispatch test alert.'));
      }
    } catch {
      setWebhookError('Network error while dispatching test alert.');
    } finally {
      setTestingWebhookId(null);
    }
  };

  const handleDeleteWebhook = async (webhook: DenyEmailWebhook) => {
    setWebhookError(null);
    setWebhookNotice(null);
    setDeletingWebhookId(webhook.id);
    try {
      const res = await callConsoleApi<{ ok?: boolean; error?: unknown }>({
        method: 'DELETE',
        path: `/api/v1/alerts/webhooks/${encodeURIComponent(webhook.id)}`,
        authToken,
      });
      if (!res.ok) {
        setWebhookError(extractApiError(res.data, 'Failed to delete webhook.'));
        return;
      }
      setWebhooks((prev) => prev.filter((item) => item.id !== webhook.id));
      setWebhookNotice(`Removed DENY email webhook "${webhook.name}".`);
    } catch {
      setWebhookError('Network error while deleting webhook.');
    } finally {
      setDeletingWebhookId(null);
    }
  };

  const handleClearDeliveries = async () => {
    setWebhookError(null);
    try {
      const res = await callConsoleApi<{ ok?: boolean }>({
        method: 'DELETE',
        path: '/api/v1/alerts/deliveries',
        authToken,
      });
      if (res.ok) {
        setDeliveries([]);
        setWebhookNotice('Cleared alert delivery history.');
      }
    } catch {
      setWebhookError('Unable to clear delivery log.');
    }
  };

  const sampleAlertPayload = useMemo(() => {
    const previewRecipients = formRecipients
      .split(/[\s,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const recipients =
      previewRecipients.length > 0
        ? previewRecipients
        : webhooks[0]?.recipients ?? ['(your alert address)'];
    const payload: Record<string, unknown> = {
      event: 'decision.deny',
      triggered_at: '2026-11-24T14:32:10.000Z',
      is_test: false,
      webhook_id: webhooks[0]?.id ?? 'emw_example_01',
      email: {
        to: recipients,
        subject: '[DENY Alert] RET-1003 · Risk 100.0/100 · $1999.00',
        text:
          'Returns Fraud Agent triggered a DENY decision for RET-1003.\nRisk Score: 100.0 / 100\nReturn Value: $1999.00\nRefund Payout Gate: hold_for_investigation',
      },
      decision: {
        request_id: 'RET-1003',
        action: 'deny',
        risk_score: 100,
        raw_score: 185,
        total_value: 1999,
        recommended_refund_gate: 'hold_for_investigation',
        signals: [
          { name: 'fraud_history', points: 70, detail: '3 prior fraud flags on account' },
          { name: 'suspicious_reason', points: 40, detail: "Reason 'empty_box' matches abuse pattern" },
        ],
      },
    };
    if (formIncludeDetails) {
      payload.details = {
        customer_id: 'C-509',
        customer_email: 'buyer@example.com',
        reason: 'empty_box',
        items: [{ sku: 'EL-999', name: 'Flagship Workstation Laptop', category: 'electronics', unit_price: 1999, quantity: 1 }],
      };
    }
    return JSON.stringify(payload, null, 2);
  }, [formRecipients, formIncludeDetails, webhooks]);

  useToast(copiedPayload ? 'Sample payload copied' : null, 'success');
  const handleCopySamplePayload = () => {
    void copyText(sampleAlertPayload, { silent: true }).then((ok) => {
      if (!ok) return;
      setCopiedPayload(true);
      setTimeout(() => setCopiedPayload(false), 1800);
    });
  };

  const activeWebhookCount = webhooks.filter((w) => w.enabled).length;

  const testResults = useMemo(() => {
    void runCounter;
    return runFraudAgentTestSuite(testMode === 'default' ? DEFAULT_RULE_CONFIG : config);
  }, [testMode, config, runCounter]);

  const passedCount = testResults.filter((t) => t.passed).length;
  const totalTimeMs = testResults.reduce((acc, t) => acc + t.durationMs, 0);

  const updateWeight = (key: keyof RuleConfig['weights'], value: number) => {
    const clean = Math.max(0, Math.min(100, Math.round(value) || 0));
    onChangeConfig({
      ...config,
      weights: {
        ...config.weights,
        [key]: clean,
      },
    });
  };

  const ruleRows: Array<{
    signal: SignalName;
    primaryWeightKey: keyof RuleConfig['weights'];
    primaryLabel: string;
    secondaryWeightKey?: keyof RuleConfig['weights'];
    secondaryLabel?: string;
  }> = [
    // Core 9
    {
      signal: 'fraud_history',
      primaryWeightKey: 'fraudHistoryHigh',
      primaryLabel: '2+ flags',
      secondaryWeightKey: 'fraudHistorySingle',
      secondaryLabel: '1 flag',
    },
    {
      signal: 'suspicious_reason',
      primaryWeightKey: 'suspiciousReason',
      primaryLabel: 'Abuse pattern',
    },
    {
      signal: 'frequent_returner',
      primaryWeightKey: 'frequentReturnerHigh',
      primaryLabel: '≥80% rate',
      secondaryWeightKey: 'frequentReturnerMedium',
      secondaryLabel: '50–79% rate',
    },
    {
      signal: 'high_value',
      primaryWeightKey: 'highValueStandard',
      primaryLabel: '≥1× threshold',
      secondaryWeightKey: 'highValueTriple',
      secondaryLabel: '≥3× threshold',
    },
    {
      signal: 'new_account',
      primaryWeightKey: 'newAccount',
      primaryLabel: '<7d & ≤2 orders',
    },
    {
      signal: 'return_velocity',
      primaryWeightKey: 'returnVelocityMedium',
      primaryLabel: '3–4 in 7d',
      secondaryWeightKey: 'returnVelocityHigh',
      secondaryLabel: '5+ in 7d',
    },
    {
      signal: 'condition',
      primaryWeightKey: 'conditionMissingPackaging',
      primaryLabel: 'No packaging',
      secondaryWeightKey: 'conditionOpenedDefect',
      secondaryLabel: 'Opened defect',
    },
    {
      signal: 'abuse_category',
      primaryWeightKey: 'abuseCategory',
      primaryLabel: 'Matched cat.',
    },
    {
      signal: 'serial_swap_risk',
      primaryWeightKey: 'serialSwapRisk',
      primaryLabel: 'Elec. ≥ min',
    },
    // Return Abuse Detection (5)
    {
      signal: 'wardrobing_pattern',
      primaryWeightKey: 'wardrobingPattern',
      primaryLabel: 'Tags / wear',
    },
    {
      signal: 'bracketing_abuse',
      primaryWeightKey: 'bracketingAbuse',
      primaryLabel: '3+ variants',
    },
    {
      signal: 'policy_window_gaming',
      primaryWeightKey: 'policyWindowGaming',
      primaryLabel: 'Window edge',
    },
    {
      signal: 'cross_account_ring',
      primaryWeightKey: 'crossAccountRing',
      primaryLabel: 'Linked accts / stores',
    },
    {
      signal: 'serial_returner_abuse',
      primaryWeightKey: 'serialReturnerAbuse',
      primaryLabel: '6+/90d or 3+ streak',
    },
    // Refund & Retail Fraud (10)
    {
      signal: 'stolen_goods_return',
      primaryWeightKey: 'stolenGoodsReturn',
      primaryLabel: 'ORC / unmatched',
    },
    {
      signal: 'receipt_fraud',
      primaryWeightKey: 'receiptFraud',
      primaryLabel: 'Forged / duplicate',
    },
    {
      signal: 'item_swap_detected',
      primaryWeightKey: 'itemSwapDetected',
      primaryLabel: 'Serial / counterfeit',
    },
    {
      signal: 'empty_box_return',
      primaryWeightKey: 'emptyBoxReturn',
      primaryLabel: 'Empty / ≥75% wt',
    },
    {
      signal: 'gift_card_unfunded_drain',
      primaryWeightKey: 'giftCardUnfundedDrain',
      primaryLabel: 'Unfunded drain',
    },
    {
      signal: 'ml_feature_anomaly',
      primaryWeightKey: 'mlFeatureAnomaly',
      primaryLabel: 'ML score ≥65%',
    },
    {
      signal: 'gc_activated_then_voided',
      primaryWeightKey: 'gcActivatedThenVoided',
      primaryLabel: 'Void after activate',
    },
    {
      signal: 'gc_pos_offline_load',
      primaryWeightKey: 'gcPosOfflineLoad',
      primaryLabel: 'POS offline load',
    },
    {
      signal: 'gc_rapid_load_redeem',
      primaryWeightKey: 'gcRapidLoadRedeem',
      primaryLabel: 'Redeem ≤15m',
    },
    {
      signal: 'gc_excessive_manager_overrides',
      primaryWeightKey: 'gcExcessiveManagerOverrides',
      primaryLabel: '≥3 overrides / 24h',
    },
    {
      signal: 'gc_shift_end_load',
      primaryWeightKey: 'gcShiftEndLoad',
      primaryLabel: '≤15m before close',
    },
    {
      signal: 'gc_threshold_structuring',
      primaryWeightKey: 'gcThresholdStructuring',
      primaryLabel: '≥3 below-limit cards',
    },
    {
      signal: 'gc_same_employee_collusion',
      primaryWeightKey: 'gcSameEmployeeCollusion',
      primaryLabel: 'Single-emp lifecycle',
    },
    {
      signal: 'gc_suspended_canceled_sale',
      primaryWeightKey: 'gcSuspendedCanceledSale',
      primaryLabel: 'Suspended/canceled',
    },
    {
      signal: 'money_order_fraud',
      primaryWeightKey: 'moneyOrderFraud',
      primaryLabel: 'Counterfeit / dup / unfunded',
    },
    {
      signal: 'money_order_structuring',
      primaryWeightKey: 'moneyOrderStructuring',
      primaryLabel: 'AML structuring / cash-out',
    },
    {
      signal: 'friendly_fraud_chargeback',
      primaryWeightKey: 'friendlyFraudChargeback',
      primaryLabel: 'Dispute overlap',
    },
    {
      signal: 'ftid_carrier_anomaly',
      primaryWeightKey: 'ftidCarrierAnomaly',
      primaryLabel: 'FTID / ≥35% wt',
    },
    {
      signal: 'refund_method_mismatch',
      primaryWeightKey: 'refundMethodMismatch',
      primaryLabel: 'Rail diversion',
    },
    {
      signal: 'instant_refund_abuse',
      primaryWeightKey: 'instantRefundAbuse',
      primaryLabel: 'Unverified drop',
    },
    {
      signal: 'promo_bundle_exploit',
      primaryWeightKey: 'promoBundleExploit',
      primaryLabel: 'Bundle arbitrage',
    },
  ];

  const visibleRows =
    domainFilter === 'all'
      ? ruleRows
      : ruleRows.filter((r) => SIGNAL_METADATA[r.signal].domain === domainFilter);

  return (
    <div className="space-y-6">
      <RulesSavePanel
        config={config}
        scope={scopeId}
        scopeLabel={scopeLabel}
        authToken={authToken}
        canEdit={canEdit}
        onChangeConfig={onChangeConfig}
        onLoadSaved={onLoadSavedPolicy ?? onChangeConfig}
      />
      {/* Section 0: Fraud Policy Templates (saved on the server) */}
      <section className="bg-neutral-950 border border-neutral-800 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-neutral-800 flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Bookmark size={14} className="text-neutral-200 shrink-0" aria-hidden="true" />
              <h2 className="text-sm font-semibold text-white">
                Fraud Policy Templates
              </h2>
            </div>
            <p className="mt-0.5 text-xs text-neutral-400 font-mono tabular-nums">
              {customTemplates.length} saved on the server · {BUILT_IN_POLICY_TEMPLATES.length} starter presets · Active:{' '}
              <span className="text-neutral-200 font-sans font-medium">
                {activeTemplateMatch ? activeTemplateMatch.name : 'Unsaved custom policy'}
              </span>
            </p>
          </div>

          <div
            className="flex items-center gap-1 p-1 bg-neutral-900 border border-neutral-800 rounded-md"
            role="group"
            aria-label="Filter fraud policy templates"
          >
            {(
              [
                { id: 'all', label: `All (${allTemplates.length})` },
                { id: 'custom', label: `Saved (${customTemplates.length})` },
                { id: 'builtin', label: `Starters (${BUILT_IN_POLICY_TEMPLATES.length})` },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setTemplateFilter(tab.id)}
                className={`px-2.5 py-1 text-xs font-medium rounded-sm transition-colors whitespace-nowrap cursor-pointer ${
                  templateFilter === tab.id
                    ? 'bg-white text-black font-semibold'
                    : 'text-neutral-400 hover:text-white'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {/* Save Active Policy as Named Template Form */}
        <form
          onSubmit={handleSaveTemplate}
          className="px-5 py-4 border-b border-neutral-800 bg-black/50 space-y-2.5"
        >
          <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
            <div className="md:col-span-4">
              <label
                htmlFor="policy-template-name"
                className="block text-xs font-medium text-neutral-400 mb-1"
              >
                Template Name
              </label>
              <input
                id="policy-template-name"
                type="text"
                maxLength={80}
                placeholder="e.g. Holiday High-Value Electronics Policy"
                value={templateName}
                onChange={(e) => setTemplateName(e.target.value)}
                className="w-full h-9 px-3 text-xs bg-black text-neutral-100 placeholder:text-neutral-600 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
              />
            </div>

            <div className="md:col-span-5">
              <label
                htmlFor="policy-template-desc"
                className="block text-xs font-medium text-neutral-400 mb-1"
              >
                Description (Optional)
              </label>
              <input
                id="policy-template-desc"
                type="text"
                maxLength={200}
                placeholder="Captures thresholds, 18 signal weights, abuse automation & mitigation rules"
                value={templateDescription}
                onChange={(e) => setTemplateDescription(e.target.value)}
                className="w-full h-9 px-3 text-xs bg-black text-neutral-100 placeholder:text-neutral-600 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
              />
            </div>

            <div className="md:col-span-3 flex justify-end">
              <button
                type="submit"
                className="w-full md:w-auto inline-flex items-center justify-center gap-1.5 h-9 px-4 text-xs font-semibold text-black bg-white rounded-md hover:bg-neutral-200 transition-colors whitespace-nowrap cursor-pointer"
              >
                <Save size={13} aria-hidden="true" />
                <span>Save Current Policy</span>
              </button>
            </div>
          </div>

          {templateError && (
            <div className="text-xs text-red-400 flex items-center gap-1.5 pt-0.5" role="alert">
              <XCircle size={13} className="shrink-0" aria-hidden="true" />
              <span>{templateError}</span>
            </div>
          )}
          {templateNotice && !templateError && (
            <div className="text-xs text-emerald-400 flex items-center gap-1.5 pt-0.5" role="status">
              <CheckCircle2 size={13} className="shrink-0" aria-hidden="true" />
              <span>{templateNotice}</span>
            </div>
          )}
        </form>

        {/* Saved & Starter Policy Templates Table */}
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-neutral-800 text-xs font-medium text-neutral-400">
                <th className="py-2.5 pl-5 pr-3 whitespace-nowrap">Policy Template</th>
                <th className="py-2.5 px-3 whitespace-nowrap">Thresholds</th>
                <th className="py-2.5 px-3 whitespace-nowrap">Automation &amp; Mitigations</th>
                <th className="py-2.5 pl-3 pr-5 text-right whitespace-nowrap">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-800/70 text-xs">
              {visibleTemplates.length === 0 ? (
                <tr>
                  <td colSpan={4} className="py-7 px-5 text-center text-neutral-500">
                    No custom templates saved yet. Tune your thresholds, weights, or mitigation rules below and click &ldquo;Save Current Policy&rdquo; to store a reusable template on the server.
                  </td>
                </tr>
              ) : (
                visibleTemplates.map((tpl) => {
                  const isActive = configsMatch(tpl.config, config);
                  const activeMits = tpl.config.automatedMitigations.filter((m) => m.enabled).length;
                  return (
                    <tr key={tpl.id} className="hover:bg-neutral-900/60">
                      <td className="py-3 pl-5 pr-3 align-middle">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-white">{tpl.name}</span>
                          <span className="text-neutral-700" aria-hidden="true">·</span>
                          <span className="text-[11px] text-neutral-500">
                            {tpl.builtIn ? 'Starter Preset' : `Saved ${formatShortTime(tpl.savedAt)}`}
                          </span>
                          {isActive && (
                            <>
                              <span className="text-neutral-700" aria-hidden="true">·</span>
                              <span className="text-[11px] font-semibold text-emerald-400">
                                Active
                              </span>
                            </>
                          )}
                        </div>
                        {tpl.description && (
                          <div className="mt-0.5 text-[11px] text-neutral-400 max-w-2xl">
                            {tpl.description}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3 align-middle whitespace-nowrap font-mono tabular-nums">
                        <div className="text-neutral-100">
                          Review {tpl.config.manualReviewThreshold} / Deny {tpl.config.denyThreshold}
                        </div>
                        <div className="mt-0.5 text-[11px] text-neutral-500">
                          High Val ${tpl.config.highValueThreshold} · Serial ${tpl.config.serialSwapMinPrice}
                        </div>
                      </td>
                      <td className="py-3 px-3 align-middle whitespace-nowrap font-mono tabular-nums">
                        <div
                          className={
                            tpl.config.returnAbuseAutomation.enabled
                              ? 'text-emerald-400'
                              : 'text-neutral-500'
                          }
                        >
                          Abuse Auto: {tpl.config.returnAbuseAutomation.enabled ? 'ON' : 'OFF'}
                        </div>
                        <div className="mt-0.5 text-[11px] text-neutral-500">
                          {activeMits} active mitigation{activeMits === 1 ? '' : 's'}
                        </div>
                      </td>
                      <td className="py-3 pl-3 pr-5 align-middle text-right whitespace-nowrap">
                        <div className="inline-flex items-center justify-end gap-2">
                          {isActive ? (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-emerald-400">
                              <Check size={13} aria-hidden="true" />
                              <span>Loaded</span>
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => handleLoadTemplate(tpl)}
                              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-neutral-100 bg-neutral-900 border border-neutral-700 rounded-md hover:bg-neutral-800 transition-colors whitespace-nowrap cursor-pointer"
                            >
                              <Download size={12} aria-hidden="true" />
                              <span>Load</span>
                            </button>
                          )}

                          {!tpl.builtIn && !isActive && (
                            <button
                              type="button"
                              onClick={() => handleOverwriteTemplate(tpl)}
                              title="Overwrite this saved template with the active scoring policy"
                              className="px-2.5 py-1.5 text-xs font-medium text-neutral-400 hover:text-white transition-colors whitespace-nowrap cursor-pointer"
                            >
                              Overwrite
                            </button>
                          )}

                          {!tpl.builtIn && (
                            <button
                              type="button"
                              onClick={() => handleDeleteTemplate(tpl)}
                              aria-label={`Delete saved policy template ${tpl.name}`}
                              className="p-1.5 text-neutral-500 hover:text-red-400 transition-colors cursor-pointer"
                            >
                              <Trash2 size={14} aria-hidden="true" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Section 1: Decision Thresholds & Signal Weights */}
      <section className="bg-neutral-950 border border-neutral-800 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-neutral-800 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-white">
              Scoring Policy &amp; 18-Signal Matrix (Core · Return Abuse · Refund Fraud)
            </h2>
            <p className="mt-0.5 text-xs text-neutral-400">
              Adjust thresholds or point weights to recalculate every return in the Review Queue immediately. Score is capped at 100.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1 p-1 bg-neutral-900 border border-neutral-800 rounded-md">
              {(
                [
                  { id: 'all', label: 'All (18)' },
                  { id: 'core', label: 'Core (9)' },
                  { id: 'return_abuse', label: 'Return Abuse (4)' },
                  { id: 'refund_fraud', label: 'Refund Fraud (5)' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setDomainFilter(tab.id)}
                  className={`px-2.5 py-1 text-xs font-medium rounded-sm transition-colors whitespace-nowrap cursor-pointer ${
                    domainFilter === tab.id
                      ? 'bg-white text-black'
                      : 'text-neutral-400 hover:text-white'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {!isDefaultConfig && (
              <button
                type="button"
                onClick={onResetConfig}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-neutral-200 bg-neutral-900 border border-neutral-700 rounded-md hover:bg-neutral-800 whitespace-nowrap cursor-pointer"
              >
                <RotateCcw size={13} aria-hidden="true" />
                <span>Reset to Defaults</span>
              </button>
            )}
          </div>
        </div>

        {/* Threshold Controls */}
        <div className="px-5 py-4 border-b border-neutral-800 bg-black/50 grid grid-cols-2 lg:grid-cols-4 gap-4">
          {(() => {
            const reviewSeverity = conflictReport.thresholdConflictMap.manualReviewThreshold;
            const denySeverity = conflictReport.thresholdConflictMap.denyThreshold;
            const highValSeverity = conflictReport.thresholdConflictMap.highValueThreshold;
            const serialSeverity = conflictReport.thresholdConflictMap.serialSwapMinPrice;
            const inputTone = (sev: 'error' | 'warning' | undefined) =>
              sev === 'error'
                ? 'border-red-500/70 bg-red-950/20 text-red-100 focus:border-red-400'
                : sev === 'warning'
                  ? 'border-amber-500/70 bg-amber-950/15 text-amber-100 focus:border-amber-400'
                  : 'border-neutral-800 bg-black text-neutral-100 focus:border-neutral-400';

            return (
              <>
                <div>
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <label
                      htmlFor="rule-manual-review-threshold"
                      className="block text-xs font-medium text-neutral-400"
                    >
                      Manual Review Threshold
                    </label>
                    {reviewSeverity && (
                      <span
                        className={`font-mono text-[10px] uppercase tracking-wider ${
                          reviewSeverity === 'error' ? 'text-red-400' : 'text-amber-400'
                        }`}
                      >
                        {reviewSeverity === 'error' ? 'Conflict' : 'Overlap'}
                      </span>
                    )}
                  </div>
                  <input
                    id="rule-manual-review-threshold"
                    type="number"
                    min={1}
                    max={100}
                    aria-invalid={reviewSeverity === 'error'}
                    value={config.manualReviewThreshold}
                    onChange={(e) => {
                      const parsed = Number(e.target.value);
                      const v = Number.isFinite(parsed)
                        ? Math.max(1, Math.min(100, Math.round(parsed)))
                        : 1;
                      onChangeConfig({ ...config, manualReviewThreshold: v });
                    }}
                    className={`w-full h-9 px-3 text-sm font-mono tabular-nums border rounded-md focus:outline-none transition-colors ${inputTone(reviewSeverity)}`}
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <label
                      htmlFor="rule-deny-threshold"
                      className="block text-xs font-medium text-neutral-400"
                    >
                      Deny Threshold
                    </label>
                    {denySeverity && (
                      <span
                        className={`font-mono text-[10px] uppercase tracking-wider ${
                          denySeverity === 'error' ? 'text-red-400' : 'text-amber-400'
                        }`}
                      >
                        {denySeverity === 'error' ? 'Conflict' : 'Overlap'}
                      </span>
                    )}
                  </div>
                  <input
                    id="rule-deny-threshold"
                    type="number"
                    min={1}
                    max={100}
                    aria-invalid={denySeverity === 'error'}
                    value={config.denyThreshold}
                    onChange={(e) => {
                      const parsed = Number(e.target.value);
                      const v = Number.isFinite(parsed)
                        ? Math.max(1, Math.min(100, Math.round(parsed)))
                        : 65;
                      onChangeConfig({ ...config, denyThreshold: v });
                    }}
                    className={`w-full h-9 px-3 text-sm font-mono tabular-nums border rounded-md focus:outline-none transition-colors ${inputTone(denySeverity)}`}
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <label
                      htmlFor="rule-high-value-threshold"
                      className="block text-xs font-medium text-neutral-400"
                    >
                      High Value Threshold ($)
                    </label>
                    {highValSeverity && (
                      <span
                        className={`font-mono text-[10px] uppercase tracking-wider ${
                          highValSeverity === 'error' ? 'text-red-400' : 'text-amber-400'
                        }`}
                      >
                        Overlap
                      </span>
                    )}
                  </div>
                  <input
                    id="rule-high-value-threshold"
                    type="number"
                    min={50}
                    step={50}
                    aria-invalid={highValSeverity === 'error'}
                    value={config.highValueThreshold}
                    onChange={(e) => {
                      const v = Math.max(1, Number(e.target.value) || 500);
                      onChangeConfig({ ...config, highValueThreshold: v });
                    }}
                    className={`w-full h-9 px-3 text-sm font-mono tabular-nums border rounded-md focus:outline-none transition-colors ${inputTone(highValSeverity)}`}
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <label
                      htmlFor="rule-serial-swap-min-price"
                      className="block text-xs font-medium text-neutral-400"
                    >
                      Serial Swap Min Price ($)
                    </label>
                    {serialSeverity && (
                      <span
                        className={`font-mono text-[10px] uppercase tracking-wider ${
                          serialSeverity === 'error' ? 'text-red-400' : 'text-amber-400'
                        }`}
                      >
                        Overlap
                      </span>
                    )}
                  </div>
                  <input
                    id="rule-serial-swap-min-price"
                    type="number"
                    min={10}
                    step={25}
                    aria-invalid={serialSeverity === 'error'}
                    value={config.serialSwapMinPrice}
                    onChange={(e) => {
                      const v = Math.max(1, Number(e.target.value) || 200);
                      onChangeConfig({ ...config, serialSwapMinPrice: v });
                    }}
                    className={`w-full h-9 px-3 text-sm font-mono tabular-nums border rounded-md focus:outline-none transition-colors ${inputTone(serialSeverity)}`}
                  />
                </div>
              </>
            );
          })()}
        </div>

        {/* Live Decision Band & Rule Conflict Detector */}
        <div
          role={conflictReport.status === 'error' ? 'alert' : 'status'}
          aria-label="Scoring rule conflict detector"
          className={`px-5 py-3.5 border-b border-neutral-800 space-y-3 ${
            conflictReport.status === 'error'
              ? 'bg-red-950/15'
              : conflictReport.status === 'warning'
                ? 'bg-amber-950/10'
                : 'bg-black/40'
          }`}
        >
          {/* Decision Band Ruler (0–100) */}
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <div className="flex items-center gap-2">
                {conflictReport.status === 'clean' ? (
                  <ShieldCheck size={14} className="text-emerald-400 shrink-0" aria-hidden="true" />
                ) : (
                  <AlertTriangle
                    size={14}
                    className={
                      conflictReport.status === 'error'
                        ? 'text-red-400 shrink-0'
                        : 'text-amber-400 shrink-0'
                    }
                    aria-hidden="true"
                  />
                )}
                <span className="font-semibold text-white">Conflict Detector</span>
                <span className="text-neutral-600" aria-hidden="true">·</span>
                {conflictReport.status === 'clean' ? (
                  <span className="text-emerald-400">
                    Clean — no overlapping or contradictory rules detected
                  </span>
                ) : (
                  <span
                    className={`font-mono tabular-nums ${
                      conflictReport.status === 'error' ? 'text-red-300' : 'text-amber-300'
                    }`}
                  >
                    {conflictReport.errorCount > 0 &&
                      `${conflictReport.errorCount} contradiction${conflictReport.errorCount === 1 ? '' : 's'}`}
                    {conflictReport.errorCount > 0 && conflictReport.warningCount > 0 && ' · '}
                    {conflictReport.warningCount > 0 &&
                      `${conflictReport.warningCount} overlap${conflictReport.warningCount === 1 ? '' : 's'}`}
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-3 font-mono tabular-nums text-[11px] text-neutral-400">
                <span>
                  Approve{' '}
                  <span className="text-emerald-400">
                    0–{Math.max(0, Math.min(config.manualReviewThreshold, config.denyThreshold) - 1)}
                  </span>
                </span>
                <span>
                  Review{' '}
                  {config.manualReviewThreshold < config.denyThreshold ? (
                    <span className="text-amber-300">
                      {config.manualReviewThreshold}–{config.denyThreshold - 1}
                    </span>
                  ) : (
                    <span className="text-red-400">Unreachable</span>
                  )}
                </span>
                <span>
                  Deny <span className="text-red-400">{config.denyThreshold}–100</span>
                </span>
                {hasFixableConflicts && (
                  <button
                    type="button"
                    onClick={() => onChangeConfig(resolveAllRuleConflicts(config))}
                    className="inline-flex items-center gap-1 px-2.5 py-1 font-sans text-[11px] font-semibold text-black bg-white rounded-sm hover:bg-neutral-200 transition-colors whitespace-nowrap cursor-pointer"
                  >
                    <Wrench size={11} aria-hidden="true" />
                    <span>Resolve All ({conflictReport.conflicts.length})</span>
                  </button>
                )}
              </div>
            </div>

            {/* 0–100 Band Bar */}
            <div
              className="relative h-2 w-full rounded-xs overflow-hidden bg-neutral-900 border border-neutral-800 flex"
              aria-hidden="true"
            >
              {config.manualReviewThreshold < config.denyThreshold ? (
                <>
                  <div
                    className="h-full bg-emerald-500/45 transition-all"
                    style={{ width: `${Math.max(0, Math.min(100, config.manualReviewThreshold))}%` }}
                  />
                  <div
                    className="h-full bg-amber-400/55 transition-all"
                    style={{
                      width: `${Math.max(0, config.denyThreshold - config.manualReviewThreshold)}%`,
                    }}
                  />
                  <div
                    className="h-full bg-red-500/55 transition-all flex-1"
                  />
                </>
              ) : (
                <>
                  <div
                    className="h-full bg-emerald-500/35 transition-all"
                    style={{ width: `${Math.max(0, Math.min(100, config.denyThreshold))}%` }}
                  />
                  <div
                    className="h-full bg-red-500/80 transition-all"
                    style={{
                      width: `${Math.max(2, Math.min(100 - config.denyThreshold, config.manualReviewThreshold - config.denyThreshold + 1))}%`,
                    }}
                  />
                  <div className="h-full bg-red-500/45 transition-all flex-1" />
                </>
              )}
            </div>
          </div>

          {/* Conflict Items List */}
          {conflictReport.conflicts.length > 0 && (
            <ul className="space-y-2">
              {conflictReport.conflicts.map((conflict) => (
                <li
                  key={conflict.id}
                  className={`flex flex-wrap sm:flex-nowrap items-start justify-between gap-3 px-3 py-2 rounded-md border text-xs ${
                    conflict.severity === 'error'
                      ? 'bg-black/80 border-red-500/40'
                      : 'bg-black/80 border-amber-500/35'
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`font-mono text-[10px] uppercase tracking-wider font-semibold ${
                          conflict.severity === 'error' ? 'text-red-400' : 'text-amber-400'
                        }`}
                      >
                        {conflict.severity === 'error' ? 'Contradiction' : 'Overlap'}
                      </span>
                      <span className="font-semibold text-white">{conflict.title}</span>
                    </div>
                    <p className="mt-0.5 text-[11px] text-neutral-400 leading-relaxed">
                      {conflict.detail}
                    </p>
                  </div>

                  {conflict.resolve && (
                    <button
                      type="button"
                      onClick={() => onChangeConfig(conflict.resolve!(config))}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-neutral-100 bg-neutral-900 border border-neutral-700 rounded-sm hover:bg-neutral-800 hover:border-neutral-500 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <Wrench size={11} aria-hidden="true" />
                      <span>{conflict.fixLabel ?? 'Fix'}</span>
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* Autonomous Return Abuse Enforcement Bar */}
        <div className="px-5 py-3 border-b border-neutral-800 bg-black/30 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div>
            <span className="font-semibold text-white">
              Automated Return Abuse Enforcement (No Manual Review)
            </span>
            <span className="text-neutral-500"> · </span>
            <span className="text-neutral-400">
              {config.returnAbuseAutomation.enabled
                ? `Active — auto-denies abuse ≥ ${config.returnAbuseAutomation.autoDenyMinAbusePoints} pts or composite ≥ ${config.returnAbuseAutomation.autoDenyMinCompositeScore} (instant deny on ${config.returnAbuseAutomation.autoDenySignals.join(', ') || 'threshold only'})`
                : 'Disabled — return abuse cases follow standard manual review thresholds'}
            </span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={config.returnAbuseAutomation.enabled}
            onClick={() =>
              onChangeConfig({
                ...config,
                returnAbuseAutomation: {
                  ...config.returnAbuseAutomation,
                  enabled: !config.returnAbuseAutomation.enabled,
                },
              })
            }
            className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer ${
              config.returnAbuseAutomation.enabled
                ? 'bg-white text-black hover:bg-neutral-200'
                : 'bg-neutral-900 text-neutral-300 border border-neutral-700 hover:bg-neutral-800'
            }`}
          >
            {config.returnAbuseAutomation.enabled ? 'Auto-Enforce: ON' : 'Auto-Enforce: OFF'}
          </button>
        </div>

        {/* 18-Signal Weights Table */}
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-neutral-800 text-xs font-medium text-neutral-400">
                <th className="py-2.5 pl-5 pr-3 whitespace-nowrap">Signal</th>
                <th className="py-2.5 px-3 whitespace-nowrap">Module</th>
                <th className="py-2.5 px-3 whitespace-nowrap">Trigger Condition</th>
                <th className="py-2.5 px-3 whitespace-nowrap">Primary Weight</th>
                <th className="py-2.5 pl-3 pr-5 whitespace-nowrap">Secondary Tier</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-800/70 text-xs">
              {visibleRows.map((row) => {
                const meta = SIGNAL_METADATA[row.signal];
                const sigConflict = conflictReport.signalConflictMap[row.signal];
                return (
                  <tr
                    key={row.signal}
                    className={
                      sigConflict?.severity === 'error'
                        ? 'bg-red-950/15 hover:bg-red-950/25'
                        : sigConflict?.severity === 'warning'
                          ? 'bg-amber-950/10 hover:bg-amber-950/20'
                          : 'hover:bg-neutral-900/60'
                    }
                  >
                    <td className="py-3 pl-5 pr-3 align-middle whitespace-nowrap">
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono font-semibold text-white">{row.signal}</span>
                        {sigConflict && (
                          <AlertTriangle
                            size={12}
                            aria-hidden="true"
                            className={
                              sigConflict.severity === 'error'
                                ? 'text-red-400 shrink-0'
                                : 'text-amber-400 shrink-0'
                            }
                          />
                        )}
                      </div>
                      <div className="text-neutral-500">{meta.label}</div>
                      {sigConflict && (
                        <div
                          className={`mt-0.5 text-[10px] font-medium whitespace-normal max-w-[230px] ${
                            sigConflict.severity === 'error' ? 'text-red-400' : 'text-amber-400'
                          }`}
                        >
                          {sigConflict.summary}
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-3 align-middle whitespace-nowrap">
                      <span
                        className={
                          meta.domain === 'refund_fraud'
                            ? 'text-red-400 font-medium'
                            : meta.domain === 'return_abuse'
                              ? 'text-amber-400 font-medium'
                              : 'text-neutral-400'
                        }
                      >
                        {formatDomainLabel(meta.domain)}
                      </span>
                    </td>
                    <td className="py-3 px-3 align-middle text-neutral-300 max-w-md">
                      {meta.triggerDescription}
                    </td>
                    <td className="py-3 px-3 align-middle whitespace-nowrap">
                      <div className="inline-flex items-center gap-2">
                        <input
                          type="number"
                          min={0}
                          max={100}
                          aria-label={`${row.signal} ${row.primaryLabel} points`}
                          value={config.weights[row.primaryWeightKey]}
                          onChange={(e) =>
                            updateWeight(row.primaryWeightKey, Number(e.target.value))
                          }
                          className="w-16 h-8 px-2 text-right font-mono tabular-nums text-xs bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                        />
                        <span className="text-neutral-400">pts ({row.primaryLabel})</span>
                      </div>
                    </td>
                    <td className="py-3 pl-3 pr-5 align-middle whitespace-nowrap">
                      {row.secondaryWeightKey ? (
                        <div className="inline-flex items-center gap-2">
                          <input
                            type="number"
                            min={0}
                            max={100}
                            aria-label={`${row.signal} ${row.secondaryLabel} points`}
                            value={config.weights[row.secondaryWeightKey]}
                            onChange={(e) =>
                              updateWeight(row.secondaryWeightKey!, Number(e.target.value))
                            }
                            className="w-16 h-8 px-2 text-right font-mono tabular-nums text-xs bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                          />
                          <span className="text-neutral-400">pts ({row.secondaryLabel})</span>
                        </div>
                      ) : (
                        <span className="text-neutral-600">—</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Section 1B: Automated Mitigation Actions (Zero Human Intervention) */}
      <section className="bg-neutral-950 border border-neutral-800 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-neutral-800 flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <ShieldCheck size={14} className="text-emerald-400 shrink-0" aria-hidden="true" />
              <h2 className="text-sm font-semibold text-white">
                Automated Mitigation Actions (Zero Human Intervention)
              </h2>
            </div>
            <p className="mt-0.5 text-xs text-neutral-400 font-mono tabular-nums">
              {activeMitigationCount} active of {config.automatedMitigations.length} rules
              {evaluatedDecisions.length > 0 && (
                <>
                  {' '}· {totalMitigatedCases} of {evaluatedDecisions.length} queue cases mitigated autonomously
                </>
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() =>
                handleAddPresetMitigation({
                  name: '7-Day Restocking Delay on Policy Gaming',
                  enabled: true,
                  triggerType: 'signal',
                  signal: 'policy_window_gaming',
                  minRiskScore: 12,
                  actionType: 'restocking_delay',
                  restockingDelayDays: 7,
                  bypassManualReview: true,
                })
              }
              className="px-2.5 py-1.5 text-xs font-medium text-neutral-200 bg-neutral-900 border border-neutral-800 rounded-md hover:bg-neutral-800 transition-colors whitespace-nowrap cursor-pointer"
            >
              + Restocking Delay (Policy Gaming)
            </button>
            <button
              type="button"
              onClick={() =>
                handleAddPresetMitigation({
                  name: '75% Partial Refund on Bracketing Abuse',
                  enabled: true,
                  triggerType: 'signal',
                  signal: 'bracketing_abuse',
                  minRiskScore: 15,
                  actionType: 'partial_refund',
                  partialRefundPct: 75,
                  bypassManualReview: true,
                })
              }
              className="px-2.5 py-1.5 text-xs font-medium text-neutral-200 bg-neutral-900 border border-neutral-800 rounded-md hover:bg-neutral-800 transition-colors whitespace-nowrap cursor-pointer"
            >
              + 75% Partial Refund (Bracketing)
            </button>
            <button
              type="button"
              onClick={() =>
                handleAddPresetMitigation({
                  name: 'Store Credit Only on Frequent Returner',
                  enabled: true,
                  triggerType: 'signal',
                  signal: 'frequent_returner',
                  minRiskScore: 20,
                  actionType: 'store_credit_only',
                  bypassManualReview: true,
                })
              }
              className="px-2.5 py-1.5 text-xs font-medium text-neutral-200 bg-neutral-900 border border-neutral-800 rounded-md hover:bg-neutral-800 transition-colors whitespace-nowrap cursor-pointer"
            >
              + Store Credit (Frequent Returner)
            </button>
            <button
              type="button"
              onClick={resetDefaultMitigations}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-neutral-300 bg-neutral-900 border border-neutral-700 rounded-md hover:bg-neutral-800 transition-colors whitespace-nowrap cursor-pointer"
            >
              <RotateCcw size={12} aria-hidden="true" />
              <span>Reset Rules</span>
            </button>
          </div>
        </div>

        {/* Add Custom Mitigation Rule Form */}
        <form
          onSubmit={handleAddMitigationRule}
          className="px-5 py-4 border-b border-neutral-800 bg-black/50 space-y-3"
        >
          <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
            <div className="md:col-span-3">
              <label
                htmlFor="mit-rule-name"
                className="block text-xs font-medium text-neutral-400 mb-1"
              >
                Mitigation Rule Name
              </label>
              <input
                id="mit-rule-name"
                type="text"
                maxLength={100}
                placeholder="e.g. 5-Day Restocking Hold on High Velocity"
                value={mitName}
                onChange={(e) => setMitName(e.target.value)}
                className="w-full h-9 px-3 text-xs bg-black text-neutral-100 placeholder:text-neutral-600 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
              />
            </div>

            <div className="md:col-span-2">
              <label
                htmlFor="mit-trigger-type"
                className="block text-xs font-medium text-neutral-400 mb-1"
              >
                Scenario Trigger
              </label>
              <select
                id="mit-trigger-type"
                value={mitTriggerType}
                onChange={(e) => setMitTriggerType(e.target.value as MitigationTriggerType)}
                className="w-full h-9 px-2.5 text-xs bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
              >
                <option value="signal">Specific Signal</option>
                <option value="domain">Fraud Domain</option>
                <option value="risk_band">Composite Risk Band</option>
              </select>
            </div>

            {mitTriggerType === 'signal' && (
              <div className="md:col-span-2">
                <label
                  htmlFor="mit-signal-target"
                  className="block text-xs font-medium text-neutral-400 mb-1"
                >
                  Fraud Signal
                </label>
                <select
                  id="mit-signal-target"
                  value={mitSignal}
                  onChange={(e) => setMitSignal(e.target.value as SignalName)}
                  className="w-full h-9 px-2.5 text-xs bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                >
                  {(Object.keys(SIGNAL_METADATA) as SignalName[]).map((sig) => (
                    <option key={sig} value={sig}>
                      {SIGNAL_METADATA[sig].label}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {mitTriggerType === 'domain' && (
              <div className="md:col-span-2">
                <label
                  htmlFor="mit-domain-target"
                  className="block text-xs font-medium text-neutral-400 mb-1"
                >
                  Fraud Domain
                </label>
                <select
                  id="mit-domain-target"
                  value={mitDomain}
                  onChange={(e) => setMitDomain(e.target.value as SignalDomain)}
                  className="w-full h-9 px-2.5 text-xs bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                >
                  <option value="return_abuse">Return Abuse</option>
                  <option value="refund_fraud">Refund Fraud</option>
                  <option value="core">Core Policy</option>
                </select>
              </div>
            )}

            {mitTriggerType === 'risk_band' && (
              <div className="md:col-span-2">
                <label
                  htmlFor="mit-max-score"
                  className="block text-xs font-medium text-neutral-400 mb-1"
                >
                  Max Risk Score
                </label>
                <input
                  id="mit-max-score"
                  type="number"
                  min={0}
                  max={100}
                  value={mitMaxScore}
                  onChange={(e) =>
                    setMitMaxScore(Math.max(0, Math.min(100, Number(e.target.value) || 0)))
                  }
                  className="w-full h-9 px-3 text-xs font-mono tabular-nums bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                />
              </div>
            )}

            <div className="md:col-span-1">
              <label
                htmlFor="mit-min-score"
                className="block text-xs font-medium text-neutral-400 mb-1"
              >
                Min Risk
              </label>
              <input
                id="mit-min-score"
                type="number"
                min={0}
                max={100}
                value={mitMinScore}
                onChange={(e) =>
                  setMitMinScore(Math.max(0, Math.min(100, Number(e.target.value) || 0)))
                }
                className="w-full h-9 px-2.5 text-xs font-mono tabular-nums bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
              />
            </div>

            <div className="md:col-span-2">
              <label
                htmlFor="mit-action-type"
                className="block text-xs font-medium text-neutral-400 mb-1"
              >
                Automated Action
              </label>
              <select
                id="mit-action-type"
                value={mitActionType}
                onChange={(e) => setMitActionType(e.target.value as MitigationActionType)}
                className="w-full h-9 px-2.5 text-xs bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
              >
                {(Object.keys(MITIGATION_ACTION_METADATA) as MitigationActionType[]).map((act) => (
                  <option key={act} value={act}>
                    {MITIGATION_ACTION_METADATA[act].label}
                  </option>
                ))}
              </select>
            </div>

            <div className="md:col-span-2">
              {mitActionType === 'restocking_delay' ? (
                <>
                  <label
                    htmlFor="mit-delay-days"
                    className="block text-xs font-medium text-neutral-400 mb-1"
                  >
                    Restocking Delay (Days)
                  </label>
                  <input
                    id="mit-delay-days"
                    type="number"
                    min={1}
                    max={60}
                    value={mitDelayDays}
                    onChange={(e) =>
                      setMitDelayDays(Math.max(1, Math.min(60, Number(e.target.value) || 5)))
                    }
                    className="w-full h-9 px-3 text-xs font-mono tabular-nums bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                  />
                </>
              ) : mitActionType === 'partial_refund' ? (
                <>
                  <label
                    htmlFor="mit-partial-pct"
                    className="block text-xs font-medium text-neutral-400 mb-1"
                  >
                    Refund Payout (%)
                  </label>
                  <input
                    id="mit-partial-pct"
                    type="number"
                    min={1}
                    max={99}
                    value={mitPartialPct}
                    onChange={(e) =>
                      setMitPartialPct(Math.max(1, Math.min(99, Number(e.target.value) || 75)))
                    }
                    className="w-full h-9 px-3 text-xs font-mono tabular-nums bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                  />
                </>
              ) : (
                <>
                  <span className="block text-xs font-medium text-neutral-400 mb-1">
                    Execution Mode
                  </span>
                  <div className="h-9 px-3 flex items-center text-xs text-neutral-400 bg-black/70 border border-neutral-800/80 rounded-md truncate">
                    {MITIGATION_ACTION_METADATA[mitActionType].shortLabel}
                  </div>
                </>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <label className="inline-flex items-center gap-2 text-xs text-neutral-300 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={mitBypassReview}
                  onChange={(e) => setMitBypassReview(e.target.checked)}
                  className="h-3.5 w-3.5 accent-white bg-black border-neutral-700 rounded-sm cursor-pointer"
                />
                <span>Resolve autonomously without human intervention (bypass manual review queue)</span>
              </label>
            </div>

            <button
              type="submit"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-black bg-white rounded-md hover:bg-neutral-200 transition-colors whitespace-nowrap cursor-pointer"
            >
              <Plus size={13} aria-hidden="true" />
              <span>Add Mitigation Rule</span>
            </button>
          </div>

          {mitError && (
            <div className="text-xs text-red-400 flex items-center gap-1.5 pt-1" role="alert">
              <XCircle size={13} className="shrink-0" aria-hidden="true" />
              <span>{mitError}</span>
            </div>
          )}
          {mitNotice && !mitError && (
            <div className="text-xs text-emerald-400 flex items-center gap-1.5 pt-1" role="status">
              <CheckCircle2 size={13} className="shrink-0" aria-hidden="true" />
              <span>{mitNotice}</span>
            </div>
          )}
        </form>

        {/* Configured Automated Mitigation Rules Table */}
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-neutral-800 text-xs font-medium text-neutral-400">
                <th className="py-2.5 pl-5 pr-3 whitespace-nowrap">Mitigation Rule</th>
                <th className="py-2.5 px-3 whitespace-nowrap">Fraud Scenario Trigger</th>
                <th className="py-2.5 px-3 whitespace-nowrap">Automated Action &amp; Parameter</th>
                <th className="py-2.5 px-3 whitespace-nowrap">Autonomy</th>
                <th className="py-2.5 px-3 text-right whitespace-nowrap">Queue Matches</th>
                <th className="py-2.5 pl-3 pr-5 text-right whitespace-nowrap">Status &amp; Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-800/70 text-xs">
              {config.automatedMitigations.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-8 px-5 text-center text-neutral-500">
                    No automated mitigation rules configured. Add a rule above or pick a quick preset to handle fraud scenarios automatically. Automation never approves a return that policy sent to manual review.
                  </td>
                </tr>
              ) : (
                config.automatedMitigations.map((rule) => {
                  const meta = MITIGATION_ACTION_METADATA[rule.actionType];
                  const matchCount = mitigationMatchCounts[rule.id] ?? 0;
                  const triggerLabel =
                    rule.triggerType === 'signal' && rule.signal
                      ? `${SIGNAL_METADATA[rule.signal]?.label ?? rule.signal}`
                      : rule.triggerType === 'domain' && rule.domain
                        ? `${formatDomainLabel(rule.domain)} domain`
                        : `Risk score ${rule.minRiskScore}–${rule.maxRiskScore ?? 100}`;
                  const mitConflict = conflictReport.mitigationConflictMap[rule.id];
                  return (
                    <tr
                      key={rule.id}
                      className={
                        mitConflict?.severity === 'error'
                          ? 'bg-red-950/15 hover:bg-red-950/25'
                          : mitConflict?.severity === 'warning'
                            ? 'bg-amber-950/10 hover:bg-amber-950/20'
                            : 'hover:bg-neutral-900/60'
                      }
                    >
                      <td className="py-3 pl-5 pr-3 align-middle">
                        <div className="flex items-center gap-1.5">
                          <span className="font-semibold text-white">{rule.name}</span>
                          {mitConflict && (
                            <AlertTriangle
                              size={12}
                              aria-hidden="true"
                              className={
                                mitConflict.severity === 'error'
                                  ? 'text-red-400 shrink-0'
                                  : 'text-amber-400 shrink-0'
                              }
                            />
                          )}
                        </div>
                        <div className="mt-0.5 text-[11px] text-neutral-500">
                          {meta.description}
                        </div>
                        {mitConflict && (
                          <div
                            className={`mt-1 text-[11px] font-medium ${
                              mitConflict.severity === 'error' ? 'text-red-400' : 'text-amber-400'
                            }`}
                          >
                            {mitConflict.summary}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3 align-middle whitespace-nowrap">
                        <div className="font-medium text-neutral-200">{triggerLabel}</div>
                        <div className="mt-0.5 font-mono text-[11px] text-neutral-500 tabular-nums">
                          {rule.triggerType === 'signal' && rule.signal
                            ? `${rule.signal} · risk ≥ ${rule.minRiskScore}`
                            : rule.triggerType === 'domain'
                              ? `Any ${rule.domain} signal · risk ≥ ${rule.minRiskScore}`
                              : `Composite score band`}
                        </div>
                      </td>
                      <td className="py-3 px-3 align-middle whitespace-nowrap">
                        <div className="flex items-center gap-2">
                          <span
                            className={`font-medium ${
                              rule.actionType === 'block_and_auto_deny'
                                ? 'text-red-400'
                                : rule.actionType === 'partial_refund' ||
                                    rule.actionType === 'restocking_delay'
                                  ? 'text-amber-400'
                                  : 'text-emerald-400'
                            }`}
                          >
                            {meta.shortLabel}
                          </span>
                          {rule.actionType === 'restocking_delay' && (
                            <span className="inline-flex items-center gap-1 font-mono tabular-nums text-neutral-400">
                              <input
                                type="number"
                                min={1}
                                max={60}
                                aria-label={`${rule.name} delay days`}
                                value={rule.restockingDelayDays ?? 5}
                                onChange={(e) =>
                                  updateMitigationRule(rule.id, {
                                    restockingDelayDays: Math.max(
                                      1,
                                      Math.min(60, Number(e.target.value) || 5)
                                    ),
                                  })
                                }
                                className="w-14 h-7 px-1.5 text-right text-xs font-mono tabular-nums bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                              />
                              <span>days</span>
                            </span>
                          )}
                          {rule.actionType === 'partial_refund' && (
                            <span className="inline-flex items-center gap-1 font-mono tabular-nums text-neutral-400">
                              <input
                                type="number"
                                min={1}
                                max={99}
                                aria-label={`${rule.name} partial refund percentage`}
                                value={rule.partialRefundPct ?? 80}
                                onChange={(e) =>
                                  updateMitigationRule(rule.id, {
                                    partialRefundPct: Math.max(
                                      1,
                                      Math.min(99, Number(e.target.value) || 80)
                                    ),
                                  })
                                }
                                className="w-14 h-7 px-1.5 text-right text-xs font-mono tabular-nums bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                              />
                              <span>% payout</span>
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-3 px-3 align-middle whitespace-nowrap">
                        <label className="inline-flex items-center gap-1.5 text-xs text-neutral-300 cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={rule.bypassManualReview}
                            onChange={(e) =>
                              updateMitigationRule(rule.id, {
                                bypassManualReview: e.target.checked,
                              })
                            }
                            className="h-3.5 w-3.5 accent-white bg-black border-neutral-700 rounded-sm cursor-pointer"
                          />
                          <span>
                            {rule.bypassManualReview ? 'Skip review (never approves)' : 'Keep Review Queue'}
                          </span>
                        </label>
                      </td>
                      <td className="py-3 px-3 align-middle text-right font-mono tabular-nums whitespace-nowrap">
                        <span
                          className={
                            matchCount > 0 ? 'font-semibold text-white' : 'text-neutral-500'
                          }
                        >
                          {matchCount}
                        </span>
                        <span className="text-neutral-500"> matched</span>
                      </td>
                      <td className="py-3 pl-3 pr-5 align-middle text-right whitespace-nowrap">
                        <div className="inline-flex items-center justify-end gap-3">
                          <button
                            type="button"
                            role="switch"
                            aria-checked={rule.enabled}
                            onClick={() =>
                              updateMitigationRule(rule.id, { enabled: !rule.enabled })
                            }
                            className={`text-xs font-semibold transition-colors cursor-pointer ${
                              rule.enabled
                                ? 'text-emerald-400 hover:text-emerald-300'
                                : 'text-neutral-500 hover:text-neutral-300'
                            }`}
                          >
                            {rule.enabled ? 'Active' : 'Paused'}
                          </button>
                          <button
                            type="button"
                            onClick={() => deleteMitigationRule(rule.id, rule.name)}
                            aria-label={`Remove mitigation rule ${rule.name}`}
                            className="p-1 text-neutral-500 hover:text-red-400 transition-colors cursor-pointer"
                          >
                            <Trash2 size={14} aria-hidden="true" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Section 2: DENY Decision Email Webhooks */}
      <section className="bg-neutral-950 border border-neutral-800 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-neutral-800 flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Bell size={14} className="text-red-400 shrink-0" aria-hidden="true" />
              <h2 className="text-sm font-semibold text-white">
                DENY Decision Email Webhooks
              </h2>
            </div>
            <p className="mt-0.5 text-xs text-neutral-400 font-mono tabular-nums">
              {activeWebhookCount} active of {webhooks.length} configured · Dispatches JSON email alert payloads automatically on DENY decisions
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowSchemaPreview((prev) => !prev)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap cursor-pointer ${
                showSchemaPreview
                  ? 'bg-white text-black border-white'
                  : 'bg-neutral-900 text-neutral-200 border-neutral-700 hover:bg-neutral-800'
              }`}
            >
              <Code2 size={13} aria-hidden="true" />
              <span>{showSchemaPreview ? 'Hide Payload Schema' : 'Payload Schema'}</span>
            </button>

            <button
              type="button"
              onClick={() => void loadWebhooks()}
              disabled={loadingWebhooks}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-neutral-200 bg-neutral-900 border border-neutral-700 rounded-md hover:bg-neutral-800 disabled:opacity-50 whitespace-nowrap cursor-pointer"
            >
              <RefreshCw
                size={13}
                className={loadingWebhooks ? 'animate-spin' : ''}
                aria-hidden="true"
              />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        {/* Add Email Webhook Form */}
        <form
          onSubmit={handleCreateWebhook}
          className="px-5 py-4 border-b border-neutral-800 bg-black/50 space-y-3"
        >
          <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
            <div className="md:col-span-3">
              <label
                htmlFor="deny-webhook-name"
                className="block text-xs font-medium text-neutral-400 mb-1"
              >
                Webhook Label
              </label>
              <input
                id="deny-webhook-name"
                type="text"
                maxLength={80}
                placeholder="Fraud Ops Escalation"
                value={formName}
                onChange={(e) => setFormName(e.target.value)}
                className="w-full h-9 px-3 text-xs bg-black text-neutral-100 placeholder:text-neutral-600 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
              />
            </div>

            <div className="md:col-span-4">
              <label
                htmlFor="deny-webhook-recipients"
                className="block text-xs font-medium text-neutral-400 mb-1"
              >
                Alert Email Recipient(s)
              </label>
              <input
                id="deny-webhook-recipients"
                type="text"
                placeholder="fraud-ops@company.com, risk@company.com"
                value={formRecipients}
                onChange={(e) => setFormRecipients(e.target.value)}
                className="w-full h-9 px-3 text-xs font-mono bg-black text-neutral-100 placeholder:text-neutral-600 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
              />
            </div>

            <div className="md:col-span-3">
              <label
                htmlFor="deny-webhook-url"
                className="block text-xs font-medium text-neutral-400 mb-1"
              >
                HTTPS Email Relay / Webhook URL
              </label>
              <input
                id="deny-webhook-url"
                type="url"
                placeholder="https://hooks.example.com/email-alerts"
                value={formUrl}
                onChange={(e) => setFormUrl(e.target.value)}
                className="w-full h-9 px-3 text-xs font-mono bg-black text-neutral-100 placeholder:text-neutral-600 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
              />
            </div>

            <div className="md:col-span-2">
              <label
                htmlFor="deny-webhook-min-score"
                className="block text-xs font-medium text-neutral-400 mb-1"
              >
                Min Risk Score
              </label>
              <input
                id="deny-webhook-min-score"
                type="number"
                min={1}
                max={100}
                value={formMinScore}
                onChange={(e) => {
                  setMinScoreTouched(true);
                  const val = Math.max(1, Math.min(100, Number(e.target.value) || config.denyThreshold));
                  setFormMinScore(val);
                }}
                className="w-full h-9 px-3 text-xs font-mono tabular-nums bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <label className="inline-flex items-center gap-2 text-xs text-neutral-300 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={formIncludeDetails}
                  onChange={(e) => setFormIncludeDetails(e.target.checked)}
                  className="h-3.5 w-3.5 accent-white bg-black border-neutral-700 rounded-sm cursor-pointer"
                />
                <span>Include customer &amp; line-item details in alert payload</span>
              </label>
              <span className="text-[11px] text-neutral-500">
                Public HTTPS endpoints only · Signed with <span className="font-mono text-neutral-400">X-Fraud-Alert-Signature</span>
              </span>
            </div>

            <button
              type="submit"
              disabled={submittingWebhook}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-black bg-white rounded-md hover:bg-neutral-200 disabled:opacity-50 transition-colors whitespace-nowrap cursor-pointer"
            >
              {submittingWebhook ? (
                <Loader2 size={13} className="animate-spin" aria-hidden="true" />
              ) : (
                <Plus size={13} aria-hidden="true" />
              )}
              <span>Add Email Webhook</span>
            </button>
          </div>

          {webhookError && (
            <div className="text-xs text-red-400 flex items-center gap-1.5 pt-1" role="alert">
              <XCircle size={13} className="shrink-0" aria-hidden="true" />
              <span>{webhookError}</span>
            </div>
          )}
          {webhookNotice && !webhookError && (
            <div className="text-xs text-emerald-400 flex items-center gap-1.5 pt-1" role="status">
              <CheckCircle2 size={13} className="shrink-0" aria-hidden="true" />
              <span>{webhookNotice}</span>
            </div>
          )}
        </form>

        {/* Collapsible Outbound Email Payload Schema Preview */}
        {showSchemaPreview && (
          <div className="px-5 py-4 border-b border-neutral-800 bg-black">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
              <div>
                <div className="text-xs font-semibold text-white">
                  Outbound Email Alert Webhook Payload (HTTP POST · application/json)
                </div>
                <div className="text-[11px] text-neutral-400">
                  Compatible with Zapier, Make, n8n, SendGrid/Postmark/Resend relays, or custom email workers. Headers include{' '}
                  <span className="font-mono text-neutral-300">X-Fraud-Alert-Event: decision.deny</span> and{' '}
                  <span className="font-mono text-neutral-300">X-Fraud-Alert-Recipients</span>.
                </div>
              </div>
              <button
                type="button"
                onClick={handleCopySamplePayload}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-neutral-200 bg-neutral-900 border border-neutral-700 rounded-md hover:bg-neutral-800 whitespace-nowrap cursor-pointer"
              >
                {copiedPayload ? (
                  <>
                    <Check size={12} className="text-emerald-400" aria-hidden="true" />
                    <span>Copied</span>
                  </>
                ) : (
                  <>
                    <Copy size={12} aria-hidden="true" />
                    <span>Copy JSON</span>
                  </>
                )}
              </button>
            </div>
            <pre className="p-3.5 text-[11px] leading-relaxed font-mono text-neutral-300 bg-neutral-950 border border-neutral-800 rounded-md overflow-x-auto">
              {sampleAlertPayload}
            </pre>
          </div>
        )}

        {/* Configured Webhooks Table */}
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-neutral-800 text-xs font-medium text-neutral-400">
                <th className="py-2.5 pl-5 pr-3 whitespace-nowrap">Webhook Endpoint</th>
                <th className="py-2.5 px-3 whitespace-nowrap">Email Recipients</th>
                <th className="py-2.5 px-3 whitespace-nowrap">Trigger Rule</th>
                <th className="py-2.5 px-3 whitespace-nowrap">Delivery Status</th>
                <th className="py-2.5 pl-3 pr-5 text-right whitespace-nowrap">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-800/70 text-xs">
              {loadingWebhooks && webhooks.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-8 px-5 text-center text-neutral-500">
                    Loading configured DENY email webhooks…
                  </td>
                </tr>
              ) : webhooks.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-8 px-5 text-center text-neutral-500">
                    No DENY email webhooks configured yet. Add an HTTPS email relay endpoint and recipient address above to receive automated alerts when the engine denies a return.
                  </td>
                </tr>
              ) : (
                webhooks.map((w) => {
                  const isTesting = testingWebhookId === w.id;
                  const isToggling = togglingWebhookId === w.id;
                  const isDeleting = deletingWebhookId === w.id;
                  return (
                    <tr key={w.id} className="hover:bg-neutral-900/60">
                      <td className="py-3 pl-5 pr-3 align-top">
                        <div className="font-semibold text-white">{w.name}</div>
                        <div className="mt-0.5 font-mono text-[11px] text-neutral-400 break-all max-w-sm">
                          {w.webhook_url}
                        </div>
                      </td>
                      <td className="py-3 px-3 align-top">
                        <div className="flex items-start gap-1.5 font-mono text-neutral-200">
                          <Mail size={13} className="text-neutral-500 mt-0.5 shrink-0" aria-hidden="true" />
                          <span className="break-all">{w.recipients.join(' · ')}</span>
                        </div>
                      </td>
                      <td className="py-3 px-3 align-top whitespace-nowrap">
                        <div className="font-mono tabular-nums text-red-400 font-medium">
                          DENY · ≥ {w.min_risk_score} pts
                        </div>
                        <div className="mt-0.5 text-[11px] text-neutral-500">
                          {w.include_payload_details ? 'Full customer & item details' : 'Decision summary only'}
                        </div>
                      </td>
                      <td className="py-3 px-3 align-top whitespace-nowrap">
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={isToggling}
                            onClick={() => void handleToggleWebhook(w)}
                            className={`text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50 ${
                              w.enabled
                                ? 'text-emerald-400 hover:text-emerald-300'
                                : 'text-neutral-500 hover:text-neutral-300'
                            }`}
                          >
                            {w.enabled ? 'Active' : 'Paused'}
                          </button>
                          <span className="text-neutral-700">·</span>
                          <span className="font-mono tabular-nums text-neutral-400">
                            {w.delivery_count} sent
                          </span>
                        </div>
                        <div className="mt-0.5 text-[11px] text-neutral-500 font-mono tabular-nums">
                          Last: {formatShortTime(w.last_triggered_at)}
                          {w.last_status !== 'never' && (
                            <span
                              className={
                                w.last_status === 'delivered'
                                  ? ' text-emerald-400'
                                  : ' text-red-400'
                              }
                            >
                              {' '}({w.last_status})
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-3 pl-3 pr-5 align-top text-right whitespace-nowrap">
                        <div className="inline-flex items-center justify-end gap-2">
                          <button
                            type="button"
                            disabled={isTesting}
                            onClick={() => void handleTestWebhook(w)}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-neutral-100 bg-neutral-900 border border-neutral-700 rounded-md hover:bg-neutral-800 disabled:opacity-50 whitespace-nowrap cursor-pointer"
                          >
                            {isTesting ? (
                              <Loader2 size={12} className="animate-spin" aria-hidden="true" />
                            ) : (
                              <Send size={12} aria-hidden="true" />
                            )}
                            <span>Send Test</span>
                          </button>
                          <button
                            type="button"
                            disabled={isDeleting}
                            aria-label={`Delete ${w.name}`}
                            onClick={() => void handleDeleteWebhook(w)}
                            className="inline-flex items-center justify-center p-1.5 text-neutral-400 hover:text-red-400 bg-neutral-900 border border-neutral-800 rounded-md hover:border-neutral-700 disabled:opacity-50 cursor-pointer"
                          >
                            <Trash2 size={13} aria-hidden="true" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Recent Alert Deliveries Log */}
        {deliveries.length > 0 && (
          <div className="border-t border-neutral-800">
            <div className="px-5 py-3 bg-black/50 border-b border-neutral-800 flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-semibold text-neutral-200 font-mono tabular-nums">
                Recent DENY Alert Deliveries ({deliveries.length})
              </div>
              <button
                type="button"
                onClick={() => void handleClearDeliveries()}
                className="text-xs font-medium text-neutral-400 hover:text-white whitespace-nowrap cursor-pointer"
              >
                Clear Log
              </button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-neutral-800 text-[11px] font-medium text-neutral-500">
                    <th className="py-2 pl-5 pr-3 whitespace-nowrap">Result</th>
                    <th className="py-2 px-3 whitespace-nowrap">Return / Score</th>
                    <th className="py-2 px-3 whitespace-nowrap">Webhook &amp; Recipients</th>
                    <th className="py-2 pl-3 pr-5 text-right whitespace-nowrap">Time · Latency</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-800/60 text-xs">
                  {deliveries.slice(0, 12).map((d) => (
                    <tr key={d.delivery_id} className="hover:bg-neutral-900/50">
                      <td className="py-2.5 pl-5 pr-3 align-top whitespace-nowrap">
                        {d.status === 'delivered' ? (
                          <span className="inline-flex items-center gap-1.5 font-mono font-medium text-emerald-400">
                            <CheckCircle2 size={13} aria-hidden="true" />
                            <span>HTTP {d.http_status ?? 200}</span>
                          </span>
                        ) : (
                          <div>
                            <span className="inline-flex items-center gap-1.5 font-mono font-medium text-red-400">
                              <XCircle size={13} aria-hidden="true" />
                              <span>{d.http_status ? `HTTP ${d.http_status}` : 'Failed'}</span>
                            </span>
                            {d.error && (
                              <div className="mt-0.5 text-[11px] text-neutral-400 max-w-xs truncate" title={d.error}>
                                {d.error}
                              </div>
                            )}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-3 align-top whitespace-nowrap font-mono tabular-nums">
                        <div className="text-white">
                          {d.request_id}{' '}
                          <span className="text-neutral-500">· {d.is_test ? 'Test' : 'Live'}</span>
                        </div>
                        <div className="text-[11px] text-red-400">
                          {d.risk_score.toFixed(1)}/100 · ${d.total_value.toFixed(2)}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 align-top">
                        <div className="text-neutral-200 font-medium">{d.webhook_name}</div>
                        <div className="font-mono text-[11px] text-neutral-500 break-all">
                          {d.recipients.join(' · ')}
                        </div>
                      </td>
                      <td className="py-2.5 pl-3 pr-5 align-top text-right font-mono tabular-nums text-neutral-400 whitespace-nowrap">
                        <div>{formatShortTime(d.sent_at)}</div>
                        <div className="text-[11px] text-neutral-500">{d.latency_ms.toFixed(1)} ms</div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>

      {/* Section 2B: Decision Reason Code Directory (Approve, Review, Deny, Escalate) */}
      <section className="bg-neutral-950 border border-neutral-800 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-neutral-800 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-white">
              Decision Reason Codes (Approve · Review · Deny · Escalate)
            </h2>
            <p className="mt-0.5 text-xs text-neutral-400">
              Standardized machine-readable codes assigned automatically by the scoring engine and available for compliance dispositions.
            </p>
          </div>

          <div
            className="flex items-center gap-1 p-1 bg-neutral-900 border border-neutral-800 rounded-md"
            role="group"
            aria-label="Filter reason codes by category"
          >
            {(
              [
                { id: 'all', label: 'All (19)' },
                { id: 'approve', label: 'Approve' },
                { id: 'review', label: 'Review' },
                { id: 'deny', label: 'Deny' },
                { id: 'escalate', label: 'Escalate' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setReasonCategoryFilter(tab.id)}
                className={`px-2.5 py-1 text-xs font-medium rounded-sm transition-colors whitespace-nowrap cursor-pointer ${
                  reasonCategoryFilter === tab.id
                    ? 'bg-white text-black font-semibold'
                    : 'text-neutral-400 hover:text-white'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-neutral-800 text-xs font-medium text-neutral-400">
                <th className="py-2.5 pl-5 pr-3 whitespace-nowrap">Code</th>
                <th className="py-2.5 px-3 whitespace-nowrap">Category</th>
                <th className="py-2.5 px-3 whitespace-nowrap">Reason Label</th>
                <th className="py-2.5 pl-3 pr-5">Assignment Criteria</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-800/70 text-xs">
              {(
                reasonCategoryFilter === 'all'
                  ? [
                      ...REASON_CODES_BY_CATEGORY.approve,
                      ...REASON_CODES_BY_CATEGORY.review,
                      ...REASON_CODES_BY_CATEGORY.deny,
                      ...REASON_CODES_BY_CATEGORY.escalate,
                    ]
                  : REASON_CODES_BY_CATEGORY[reasonCategoryFilter]
              ).map((rc) => {
                const categoryColor =
                  rc.category === 'approve'
                    ? 'text-emerald-400'
                    : rc.category === 'review'
                      ? 'text-amber-400'
                      : rc.category === 'deny'
                        ? 'text-red-400'
                        : 'text-orange-400';
                return (
                  <tr key={rc.code} className="hover:bg-neutral-900/50">
                    <td className="py-2.5 pl-5 pr-3 font-mono font-semibold text-white whitespace-nowrap tabular-nums">
                      {rc.code}
                    </td>
                    <td className={`py-2.5 px-3 font-semibold whitespace-nowrap ${categoryColor}`}>
                      {formatReasonCodeCategory(rc.category)}
                    </td>
                    <td className="py-2.5 px-3 font-medium text-neutral-100 whitespace-nowrap">
                      {rc.label}
                    </td>
                    <td className="py-2.5 pl-3 pr-5 text-neutral-400">
                      {rc.description}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Section 3: Automated Unit & Regression Test Suite */}
      <section className="bg-neutral-950 border border-neutral-800 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-neutral-800 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-white">
              Automated Verification Suite (tests/test_agent.py + Fixtures + Abuse &amp; Refund Tests)
            </h2>
            <p className="mt-0.5 text-xs text-neutral-400 font-mono tabular-nums">
              {passedCount}/{testResults.length} passed · Executed in {totalTimeMs.toFixed(2)} ms
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1 p-1 bg-neutral-900 border border-neutral-800 rounded-md">
              <button
                type="button"
                onClick={() => setTestMode('default')}
                className={`px-2.5 py-1 text-xs font-medium rounded-sm transition-colors whitespace-nowrap cursor-pointer ${
                  testMode === 'default'
                    ? 'bg-white text-black'
                    : 'text-neutral-400 hover:text-white'
                }`}
              >
                Default Rules
              </button>
              <button
                type="button"
                onClick={() => setTestMode('active')}
                className={`px-2.5 py-1 text-xs font-medium rounded-sm transition-colors whitespace-nowrap cursor-pointer ${
                  testMode === 'active'
                    ? 'bg-white text-black'
                    : 'text-neutral-400 hover:text-white'
                }`}
              >
                Active Policy
              </button>
            </div>

            <button
              type="button"
              onClick={() => setRunCounter((c) => c + 1)}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-black bg-white rounded-md hover:bg-neutral-200 transition-colors whitespace-nowrap cursor-pointer"
            >
              <Play size={13} aria-hidden="true" />
              <span>Re-run Suite</span>
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-neutral-800 text-xs font-medium text-neutral-400">
                <th className="py-2.5 pl-5 pr-3 whitespace-nowrap">Status</th>
                <th className="py-2.5 px-3 whitespace-nowrap">Test Case</th>
                <th className="py-2.5 px-3 whitespace-nowrap">Expected</th>
                <th className="py-2.5 px-3 whitespace-nowrap">Actual</th>
                <th className="py-2.5 pl-3 pr-5 text-right whitespace-nowrap">Time</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-800/70 text-xs">
              {testResults.map((t) => (
                <tr key={t.id} className="hover:bg-neutral-900/60">
                  <td className="py-3 pl-5 pr-3 align-top whitespace-nowrap">
                    {t.passed ? (
                      <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-400">
                        <CheckCircle2 size={14} aria-hidden="true" />
                        <span>Pass</span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 font-semibold text-red-400">
                        <XCircle size={14} aria-hidden="true" />
                        <span>Fail</span>
                      </span>
                    )}
                  </td>
                  <td className="py-3 px-3 align-top">
                    <div className="font-mono font-semibold text-white">{t.name}</div>
                    <div className="mt-0.5 text-neutral-400">{t.description}</div>
                    {t.triggeredSignals.length > 0 && (
                      <div className="mt-1 font-mono text-[11px] text-neutral-500">
                        Signals: {t.triggeredSignals.join(' · ')}
                      </div>
                    )}
                  </td>
                  <td className="py-3 px-3 align-top font-mono text-neutral-400">{t.expected}</td>
                  <td className="py-3 px-3 align-top font-mono text-neutral-100">{t.actual}</td>
                  <td className="py-3 pl-3 pr-5 align-top text-right font-mono text-neutral-500 tabular-nums whitespace-nowrap">
                    {t.durationMs.toFixed(2)} ms
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

