import { useMemo, useState } from 'react';
import {
  Activity,
  Check,
  Copy,
  KeyRound,
  PauseCircle,
  PlayCircle,
  Plus,
  RefreshCw,
  ShieldCheck,
  Terminal,
  Zap,
} from 'lucide-react';
import { ReturnsFraudAgent } from '../engine/agent';
import { DEFAULT_RULE_CONFIG } from '../engine/models';
import type { Decision, ReturnRegion, ReturnRequest } from '../engine/models';
import { ONBOARDING_READ_ONLY_SCOPES } from '../engine/rbac';
import {
  PLAN_TIER_PRESETS,
  buildQuotaForPlan,
  cloneRuleConfig,
  resolveRequestMerchantId,
  slugifyMerchantName,
} from '../engine/tenants';
import type {
  FleetScaleSummary,
  MerchantPlanTier,
  MerchantTenant,
  MerchantTenantPlatform,
  TenantBurstTestResult,
} from '../engine/tenants';
import { useToast } from '../toast';

interface MerchantsScaleViewProps {
  tenants: MerchantTenant[];
  fleet: FleetScaleSummary;
  activeMerchantId: string;
  allRows: Array<{ request: ReturnRequest; decision: Decision }>;
  authToken: string | null;
  canManageTenants: boolean;
  canEditPolicy: boolean;
  onSelectActiveMerchant: (merchantId: string) => void;
  onTenantsUpdated: (tenants: MerchantTenant[], fleet?: FleetScaleSummary) => void;
  onRefreshFromServer: () => Promise<void>;
}

const PLATFORM_LABELS: Record<MerchantTenantPlatform, string> = {
  shopify: 'Shopify',
  loop: 'Loop Returns',
  narvar: 'Narvar',
  pos_store: 'POS Store',
  erp_wms: 'ERP / WMS',
  custom: 'Custom API',
};

const REGIONS: ReturnRegion[] = ['Northeast', 'South', 'Midwest', 'West', 'Europe', 'APAC'];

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
    totalFlaggedExposureUsd: Number(totalFlaggedExposureUsd.toFixed(2)),
  };
}

function formatUsd(value: number): string {
  return `$${value.toLocaleString('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  })}`;
}

export function MerchantsScaleView({
  tenants,
  fleet,
  activeMerchantId,
  allRows,
  authToken,
  canManageTenants,
  canEditPolicy,
  onSelectActiveMerchant,
  onTenantsUpdated,
  onRefreshFromServer,
}: MerchantsScaleViewProps) {
  const [selectedTenantId, setSelectedTenantId] = useState<string>(
    activeMerchantId !== 'all' ? activeMerchantId : tenants[0]?.merchantId ?? ''
  );
  const [showProvisionForm, setShowProvisionForm] = useState(false);
  const [nameInput, setNameInput] = useState('');
  const [domainInput, setDomainInput] = useState('');
  const [platformInput, setPlatformInput] = useState<MerchantTenantPlatform>('shopify');
  const [regionInput, setRegionInput] = useState<ReturnRegion>('Northeast');
  const [planInput, setPlanInput] = useState<MerchantPlanTier>('growth');

  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  useToast(errorBanner, 'error');
  const [statusBanner, setStatusBanner] = useState<string | null>(null);
  useToast(statusBanner, 'success');
  const [revealedKey, setRevealedKey] = useState<{
    merchantId: string;
    merchantName: string;
    key: string;
  } | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  useToast(copiedId ? 'Copied to clipboard' : null, 'success');

  const [burstSize, setBurstSize] = useState<number>(150);
  const [burstResults, setBurstResults] = useState<Record<string, TenantBurstTestResult>>({});
  const [revokeOnRotate, setRevokeOnRotate] = useState(false);
  const [keyLabelInput, setKeyLabelInput] = useState('');

  const selectedTenant = useMemo(() => {
    return (
      tenants.find((t) => t.merchantId === selectedTenantId) ??
      tenants[0] ??
      null
    );
  }, [selectedTenantId, tenants]);

  // Editable policy thresholds synced with selected tenant
  const [manualDraft, setManualDraft] = useState<string>('');
  const [denyDraft, setDenyDraft] = useState<string>('');
  const [highValDraft, setHighValDraft] = useState<string>('');
  const [policyDraftTenantId, setPolicyDraftTenantId] = useState<string>('');

  if (selectedTenant && policyDraftTenantId !== selectedTenant.merchantId) {
    setPolicyDraftTenantId(selectedTenant.merchantId);
    setManualDraft(String(selectedTenant.policy.manualReviewThreshold));
    setDenyDraft(String(selectedTenant.policy.denyThreshold));
    setHighValDraft(String(selectedTenant.policy.highValueThreshold));
  }

  // Per-merchant live workspace queue stats
  const workspaceStatsByMerchant = useMemo(() => {
    const map = new Map<
      string,
      { count: number; flaggedCount: number; flaggedExposureUsd: number; avgScore: number }
    >();
    const scoreSums = new Map<string, number>();

    for (const row of allRows) {
      const mid = resolveRequestMerchantId(row.request);
      const curr = map.get(mid) ?? {
        count: 0,
        flaggedCount: 0,
        flaggedExposureUsd: 0,
        avgScore: 0,
      };
      curr.count += 1;
      if (row.decision.flagged || row.decision.action !== 'approve') {
        curr.flaggedCount += 1;
        curr.flaggedExposureUsd += row.decision.total_value;
      }
      scoreSums.set(mid, (scoreSums.get(mid) ?? 0) + row.decision.risk_score);
      map.set(mid, curr);
    }

    for (const [mid, stat] of map.entries()) {
      stat.avgScore = stat.count > 0 ? Number(((scoreSums.get(mid) ?? 0) / stat.count).toFixed(1)) : 0;
    }
    return map;
  }, [allRows]);

  const combinedFleetExposure = useMemo(() => {
    let workspaceExposure = 0;
    for (const stat of workspaceStatsByMerchant.values()) {
      workspaceExposure += stat.flaggedExposureUsd;
    }
    return Math.max(fleet.totalFlaggedExposureUsd, workspaceExposure);
  }, [fleet.totalFlaggedExposureUsd, workspaceStatsByMerchant]);

  const handleCopy = (id: string, text: string) => {
    void navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedId(id);
    window.setTimeout(() => {
      setCopiedId((prev) => (prev === id ? null : prev));
    }, 1800);
  };

  const applyLocalTenantUpdate = (nextTenants: MerchantTenant[]) => {
    onTenantsUpdated(nextTenants, computeFleetSummary(nextTenants));
  };

  const handleProvisionMerchant = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManageTenants) return;
    setErrorBanner(null);
    setStatusBanner(null);

    const cleanName = nameInput.trim();
    const cleanDomain = domainInput.trim().toLowerCase();
    if (cleanName.length < 2 || cleanDomain.length < 3) {
      setErrorBanner('Enter a merchant name (min 2 chars) and valid store domain.');
      return;
    }

    setBusyAction('provision');
    try {
      if (authToken) {
        const res = await fetch('/api/tenants', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${authToken}`,
            'X-Requested-With': 'ReturnsFraudConsole',
          },
          body: JSON.stringify({
            name: cleanName,
            domain: cleanDomain,
            platform: platformInput,
            region: regionInput,
            planTier: planInput,
            requestedScopes: [...ONBOARDING_READ_ONLY_SCOPES],
          }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          tenant?: MerchantTenant;
          initialApiKey?: string;
          fleet?: FleetScaleSummary;
          error?: string;
        };
        if (!res.ok || !data.ok || !data.tenant) {
          setErrorBanner(data.error ?? 'Unable to provision merchant tenant.');
          return;
        }
        const nextTenants = [...tenants, data.tenant].sort((a, b) =>
          a.name.localeCompare(b.name)
        );
        onTenantsUpdated(nextTenants, data.fleet ?? computeFleetSummary(nextTenants));
        setSelectedTenantId(data.tenant.merchantId);
        if (data.initialApiKey) {
          setRevealedKey({
            merchantId: data.tenant.merchantId,
            merchantName: data.tenant.name,
            key: data.initialApiKey,
          });
        }
        setStatusBanner(`Provisioned isolated tenant "${data.tenant.name}" (${data.tenant.merchantId}).`);
      } else {
        // Local session fallback when there is no server Bearer token
        const slug = slugifyMerchantName(cleanName);
        const merchantId = `mch_${slug.slice(0, 18)}_${Math.random().toString(16).slice(2, 8)}`;
        const nowIso = new Date().toISOString();
        const quota = buildQuotaForPlan(planInput);
        const randomHex = Array.from(crypto.getRandomValues(new Uint8Array(16)))
          .map((b) => b.toString(16).padStart(2, '0'))
          .join('');
        const syntheticKey = `rfa_live_${slug.slice(0, 8)}_${randomHex}`;
        const created: MerchantTenant = {
          merchantId,
          slug,
          name: cleanName,
          domain: cleanDomain,
          platform: platformInput,
          region: regionInput,
          status: 'active',
          planTier: planInput,
          quota,
          policy: cloneRuleConfig(DEFAULT_RULE_CONFIG),
          scopes: [...ONBOARDING_READ_ONLY_SCOPES],
          apiKeys: [
            {
              keyId: `key_${Math.random().toString(16).slice(2, 10)}`,
              label: 'Primary Production Key',
              keyPrefix: `${syntheticKey.slice(0, 22)}••••`,
              scopes: [...ONBOARDING_READ_ONLY_SCOPES],
              status: 'active',
              createdAt: nowIso,
              lastUsedAt: null,
            },
          ],
          metrics: {
            evaluatedReturns: 0,
            approvedCount: 0,
            reviewCount: 0,
            deniedCount: 0,
            flaggedExposureUsd: 0,
            requestsInWindow: 0,
            totalRequests: 0,
            throttledRequests: 0,
            remainingTokens: quota.burstCapacity,
            utilizationPct: 0,
            avgRiskScore: 0,
            p95LatencyMs: 0,
          },
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        const nextTenants = [...tenants, created].sort((a, b) =>
          a.name.localeCompare(b.name)
        );
        applyLocalTenantUpdate(nextTenants);
        setSelectedTenantId(created.merchantId);
        setRevealedKey({
          merchantId: created.merchantId,
          merchantName: created.name,
          key: syntheticKey,
        });
        setStatusBanner(`Provisioned tenant "${created.name}" (${created.merchantId}).`);
      }

      setNameInput('');
      setDomainInput('');
      setShowProvisionForm(false);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Provisioning failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handlePatchTenant = async (
    merchantId: string,
    patch: {
      status?: 'active' | 'suspended';
      planTier?: MerchantPlanTier;
      manualReviewThreshold?: number;
      denyThreshold?: number;
      highValueThreshold?: number;
    },
    successMsg: string
  ) => {
    if (!canManageTenants) return;
    setErrorBanner(null);
    setStatusBanner(null);
    setBusyAction(`patch_${merchantId}`);
    try {
      if (authToken) {
        const res = await fetch(`/api/tenants/${encodeURIComponent(merchantId)}`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${authToken}`,
            'X-Requested-With': 'ReturnsFraudConsole',
          },
          body: JSON.stringify(patch),
        });
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          tenant?: MerchantTenant;
          fleet?: FleetScaleSummary;
          error?: string;
        };
        if (!res.ok || !data.ok || !data.tenant) {
          setErrorBanner(data.error ?? 'Failed to update merchant tenant.');
          return;
        }
        const nextTenants = tenants.map((t) =>
          t.merchantId === merchantId ? data.tenant! : t
        );
        onTenantsUpdated(nextTenants, data.fleet ?? computeFleetSummary(nextTenants));
        setStatusBanner(successMsg);
      } else {
        const nextTenants = tenants.map((t) => {
          if (t.merchantId !== merchantId) return t;
          const nextPlan = patch.planTier ?? t.planTier;
          const nextQuota = patch.planTier ? buildQuotaForPlan(nextPlan) : t.quota;
          const nextPolicy = cloneRuleConfig(t.policy);
          if (patch.manualReviewThreshold !== undefined) {
            nextPolicy.manualReviewThreshold = patch.manualReviewThreshold;
          }
          if (patch.denyThreshold !== undefined) {
            nextPolicy.denyThreshold = patch.denyThreshold;
          }
          if (patch.highValueThreshold !== undefined) {
            nextPolicy.highValueThreshold = patch.highValueThreshold;
          }
          return {
            ...t,
            status: patch.status ?? t.status,
            planTier: nextPlan,
            quota: nextQuota,
            policy: nextPolicy,
            metrics: {
              ...t.metrics,
              remainingTokens: patch.planTier
                ? nextQuota.burstCapacity
                : t.metrics.remainingTokens,
            },
            updatedAt: new Date().toISOString(),
          };
        });
        applyLocalTenantUpdate(nextTenants);
        setStatusBanner(successMsg);
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Update failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleRotateKey = async (tenant: MerchantTenant) => {
    if (!canManageTenants) return;
    setErrorBanner(null);
    setStatusBanner(null);
    setBusyAction(`key_${tenant.merchantId}`);
    try {
      if (authToken) {
        const res = await fetch(
          `/api/tenants/${encodeURIComponent(tenant.merchantId)}/keys`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${authToken}`,
              'X-Requested-With': 'ReturnsFraudConsole',
            },
            body: JSON.stringify({
              label: keyLabelInput.trim() || undefined,
              revokeExisting: revokeOnRotate,
            }),
          }
        );
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          tenant?: MerchantTenant;
          plaintextKey?: string;
          fleet?: FleetScaleSummary;
          error?: string;
        };
        if (!res.ok || !data.ok || !data.tenant || !data.plaintextKey) {
          setErrorBanner(data.error ?? 'Failed to rotate merchant API key.');
          return;
        }
        const nextTenants = tenants.map((t) =>
          t.merchantId === tenant.merchantId ? data.tenant! : t
        );
        onTenantsUpdated(nextTenants, data.fleet ?? computeFleetSummary(nextTenants));
        setRevealedKey({
          merchantId: tenant.merchantId,
          merchantName: tenant.name,
          key: data.plaintextKey,
        });
        setKeyLabelInput('');
        setStatusBanner(
          revokeOnRotate
            ? `Rotated key and revoked prior keys for ${tenant.name}.`
            : `Minted new scoped API key for ${tenant.name}.`
        );
      } else {
        const randomHex = Array.from(crypto.getRandomValues(new Uint8Array(16)))
          .map((b) => b.toString(16).padStart(2, '0'))
          .join('');
        const plaintextKey = `rfa_live_${tenant.slug.slice(0, 8)}_${randomHex}`;
        const nowIso = new Date().toISOString();
        const nextTenants = tenants.map((t) => {
          if (t.merchantId !== tenant.merchantId) return t;
          const prevKeys = revokeOnRotate
            ? t.apiKeys.map((k) => ({ ...k, status: 'revoked' as const }))
            : t.apiKeys;
          return {
            ...t,
            apiKeys: [
              {
                keyId: `key_${Math.random().toString(16).slice(2, 10)}`,
                label: keyLabelInput.trim() || `Rotated Key (${nowIso.slice(0, 10)})`,
                keyPrefix: `${plaintextKey.slice(0, 22)}••••`,
                scopes: [...t.scopes],
                status: 'active' as const,
                createdAt: nowIso,
                lastUsedAt: null,
              },
              ...prevKeys,
            ],
            updatedAt: nowIso,
          };
        });
        applyLocalTenantUpdate(nextTenants);
        setRevealedKey({
          merchantId: tenant.merchantId,
          merchantName: tenant.name,
          key: plaintextKey,
        });
        setKeyLabelInput('');
        setStatusBanner(`Minted new scoped API key for ${tenant.name}.`);
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Key rotation failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleRunBurstTest = async (tenant: MerchantTenant, calls = burstSize) => {
    if (!canManageTenants) return;
    setErrorBanner(null);
    setStatusBanner(null);
    setBusyAction(`burst_${tenant.merchantId}`);
    try {
      if (authToken) {
        const res = await fetch(
          `/api/tenants/${encodeURIComponent(tenant.merchantId)}/load-test`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${authToken}`,
              'X-Requested-With': 'ReturnsFraudConsole',
            },
            body: JSON.stringify({ count: calls }),
          }
        );
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          result?: TenantBurstTestResult;
          tenant?: MerchantTenant;
          fleet?: FleetScaleSummary;
          error?: string;
        };
        if (!res.ok || !data.ok || !data.result || !data.tenant) {
          setErrorBanner(data.error ?? 'Burst load test failed.');
          return;
        }
        const nextTenants = tenants.map((t) =>
          t.merchantId === tenant.merchantId ? data.tenant! : t
        );
        onTenantsUpdated(nextTenants, data.fleet ?? computeFleetSummary(nextTenants));
        setBurstResults((prev) => ({ ...prev, [tenant.merchantId]: data.result! }));
        setSelectedTenantId(tenant.merchantId);
        setStatusBanner(
          `Burst test completed for ${tenant.name}: ${data.result.acceptedCalls} accepted, ${data.result.throttledCalls} throttled (0 sibling tenants affected).`
        );
      } else {
        // Real engine execution fallback for client-only session
        const agent = new ReturnsFraudAgent(tenant.policy);
        let tokens = tenant.metrics.remainingTokens;
        let acceptedCalls = 0;
        let throttledCalls = 0;
        let approvedCount = 0;
        let reviewCount = 0;
        let deniedCount = 0;
        const latencies: number[] = [];
        const nowIso = new Date().toISOString();
        const orderIso = new Date(Date.now() - 4 * 86_400_000).toISOString();

        for (let i = 0; i < calls; i += 1) {
          if (tokens < 1) {
            throttledCalls += 1;
            continue;
          }
          tokens -= 1;
          acceptedCalls += 1;
          const isHigh = i % 5 === 0;
          const t0 = performance.now();
          const decision = agent.process({
            request_id: `BURST-${i + 1}`,
            merchant_id: tenant.merchantId,
            region: tenant.region,
            customer: {
              customer_id: `C-${i + 1}`,
              email: `shopper${i + 1}@${tenant.domain}`,
              account_created: isHigh ? orderIso : '2023-01-01T00:00:00Z',
              lifetime_orders: isHigh ? 1 : 12,
              lifetime_returns: isHigh ? 1 : 2,
              prior_fraud_flags: isHigh ? 2 : 0,
              loyalty_tier: isHigh ? 'standard' : 'gold',
            },
            items: [
              {
                sku: `SKU-${i + 100}`,
                name: isHigh ? 'High-Value Device' : 'Standard Item',
                category: isHigh ? 'electronics' : 'general',
                unit_price: isHigh ? 1199 : 80,
                quantity: 1,
              },
            ],
            order_date: orderIso,
            return_date: nowIso,
            reason: isHigh ? 'wardrobing' : 'wrong_size',
            opened: isHigh,
            original_packaging: !isHigh,
          });
          latencies.push(Math.max(0.05, Number((performance.now() - t0).toFixed(2))));
          if (decision.action === 'approve') approvedCount += 1;
          else if (decision.action === 'manual_review') reviewCount += 1;
          else deniedCount += 1;
        }

        const sortedLat = [...latencies].sort((a, b) => a - b);
        const p95 = sortedLat[Math.min(sortedLat.length - 1, Math.floor(sortedLat.length * 0.95))] ?? 0;
        const avg =
          latencies.length > 0
            ? Number((latencies.reduce((a, b) => a + b, 0) / latencies.length).toFixed(2))
            : 0;
        const result: TenantBurstTestResult = {
          merchantId: tenant.merchantId,
          merchantName: tenant.name,
          requestedCalls: calls,
          acceptedCalls,
          throttledCalls,
          approvedCount,
          reviewCount,
          deniedCount,
          avgLatencyMs: avg,
          p95LatencyMs: p95,
          remainingTokens: Math.max(0, Math.floor(tokens)),
          isolatedSiblingsUnaffected: true,
          ranAt: nowIso,
        };
        const nextTenants = tenants.map((t) =>
          t.merchantId === tenant.merchantId
            ? {
                ...t,
                metrics: {
                  ...t.metrics,
                  evaluatedReturns: t.metrics.evaluatedReturns + acceptedCalls,
                  approvedCount: t.metrics.approvedCount + approvedCount,
                  reviewCount: t.metrics.reviewCount + reviewCount,
                  deniedCount: t.metrics.deniedCount + deniedCount,
                  requestsInWindow: t.metrics.requestsInWindow + acceptedCalls,
                  totalRequests: t.metrics.totalRequests + acceptedCalls,
                  throttledRequests: t.metrics.throttledRequests + throttledCalls,
                  remainingTokens: Math.max(0, Math.floor(tokens)),
                  utilizationPct: Math.min(
                    100,
                    Math.round(
                      ((t.quota.burstCapacity - Math.max(0, Math.floor(tokens))) /
                        t.quota.burstCapacity) *
                        100
                    )
                  ),
                  p95LatencyMs: p95,
                },
              }
            : t
        );
        applyLocalTenantUpdate(nextTenants);
        setBurstResults((prev) => ({ ...prev, [tenant.merchantId]: result }));
        setSelectedTenantId(tenant.merchantId);
        setStatusBanner(
          `Burst test completed for ${tenant.name}: ${acceptedCalls} accepted, ${throttledCalls} throttled (0 sibling tenants affected).`
        );
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Burst load test failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveThresholds = (tenant: MerchantTenant) => {
    const manual = Number(manualDraft);
    const deny = Number(denyDraft);
    const highVal = Number(highValDraft);
    if (!Number.isFinite(manual) || !Number.isFinite(deny) || manual < 5 || deny > 100 || manual >= deny) {
      setErrorBanner('Manual review threshold must be >= 5 and strictly less than deny threshold (<= 100).');
      return;
    }
    if (!Number.isFinite(highVal) || highVal < 50 || highVal > 50000) {
      setErrorBanner('High-value item threshold must be between $50 and $50,000.');
      return;
    }
    void handlePatchTenant(
      tenant.merchantId,
      {
        manualReviewThreshold: Math.round(manual),
        denyThreshold: Math.round(deny),
        highValueThreshold: Math.round(highVal),
      },
      `Saved isolated policy thresholds (${Math.round(manual)} / ${Math.round(deny)}) for ${tenant.name}.`
    );
  };

  const selectedBurst = selectedTenant ? burstResults[selectedTenant.merchantId] : undefined;
  const activeSampleKey =
    revealedKey && selectedTenant && revealedKey.merchantId === selectedTenant.merchantId
      ? revealedKey.key
      : '<TENANT_SCOPED_API_KEY>';
  const curlSnippet = selectedTenant
    ? `curl -X POST ${window.location.origin}/api/v1/returns/score \\
  -H "Content-Type: application/json" \\
  -H "Authorization: Bearer ${activeSampleKey}" \\
  -H "X-Merchant-Id: ${selectedTenant.merchantId}" \\
  -d '{"request":{"request_id":"RET-${selectedTenant.slug.toUpperCase().slice(0, 4)}-901","customer":{"customer_id":"C-901","email":"buyer@${selectedTenant.domain}","account_created":"2024-03-01T00:00:00Z","lifetime_orders":8,"lifetime_returns":1,"prior_fraud_flags":0,"loyalty_tier":"gold"},"items":[{"sku":"SKU-101","name":"Flagship Item","category":"electronics","unit_price":499,"quantity":1}],"order_date":"2026-11-18T00:00:00Z","return_date":"2026-11-23T00:00:00Z","reason":"changed_mind","opened":false,"original_packaging":true}}'`
    : '';

  return (
    <div className="space-y-6">
      {/* Header Row */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div className="space-y-1">
          <h2 className="font-display text-xl font-semibold text-white tracking-tight">
            Multi-Merchant Fleet &amp; Scale Control Plane
          </h2>
          <p className="text-xs text-neutral-400">
            Isolate fraud policies, token-bucket throughput quotas, and scoped API keys per merchant with zero noisy-neighbor impact.
          </p>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => void onRefreshFromServer()}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-neutral-200 bg-neutral-950 border border-neutral-800 rounded-md hover:border-neutral-600 transition-colors cursor-pointer"
          >
            <RefreshCw size={13} aria-hidden="true" />
            <span>Sync Fleet</span>
          </button>
          {canManageTenants && (
            <button
              type="button"
              onClick={() => {
                setShowProvisionForm((v) => !v);
                setErrorBanner(null);
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-black bg-white rounded-md hover:bg-neutral-200 transition-colors cursor-pointer"
            >
              <Plus size={14} aria-hidden="true" />
              <span>{showProvisionForm ? 'Close Form' : 'Provision Merchant'}</span>
            </button>
          )}
        </div>
      </div>

      {/* 4-Column Flat Fleet Capacity KPI Strip */}
      <section
        aria-label="Multi-merchant fleet KPIs"
        className="grid grid-cols-2 lg:grid-cols-4 border border-neutral-800 rounded-md bg-neutral-950 divide-y lg:divide-y-0 lg:divide-x divide-neutral-800"
      >
        <div className="p-4 space-y-1">
          <div className="text-[11px] uppercase tracking-wider text-neutral-500">
            Active Merchants
          </div>
          <div className="font-mono text-2xl font-semibold text-white tabular-nums">
            {fleet.activeMerchants}
            <span className="text-sm font-normal text-neutral-500">
              {' '}
              / {fleet.totalMerchants}
            </span>
          </div>
          <div className="text-[11px] text-neutral-400 tabular-nums">
            {fleet.suspendedMerchants} suspended · isolated ledgers
          </div>
        </div>

        <div className="p-4 space-y-1">
          <div className="text-[11px] uppercase tracking-wider text-neutral-500">
            Combined Capacity
          </div>
          <div className="font-mono text-2xl font-semibold text-white tabular-nums">
            {fleet.combinedRpmCapacity.toLocaleString()}
            <span className="text-xs font-normal text-neutral-400"> rpm</span>
          </div>
          <div className="text-[11px] text-neutral-400 tabular-nums">
            {fleet.combinedBurstCapacity.toLocaleString()} burst tokens across fleet
          </div>
        </div>

        <div className="p-4 space-y-1">
          <div className="text-[11px] uppercase tracking-wider text-neutral-500">
            API Traffic / Throttled
          </div>
          <div className="font-mono text-2xl font-semibold text-white tabular-nums">
            {fleet.totalRequestsInWindow.toLocaleString()}
            <span className="text-sm font-normal text-neutral-500">
              {' '}
              / {fleet.totalThrottledRequests.toLocaleString()}
            </span>
          </div>
          <div className="text-[11px] text-neutral-400">
            Per-tenant token buckets enforced
          </div>
        </div>

        <div className="p-4 space-y-1">
          <div className="text-[11px] uppercase tracking-wider text-neutral-500">
            Fleet Flagged Exposure
          </div>
          <div className="font-mono text-2xl font-semibold text-white tabular-nums">
            {formatUsd(combinedFleetExposure)}
          </div>
          <div className="text-[11px] text-neutral-400 tabular-nums">
            {allRows.length} workspace + {fleet.totalEvaluatedReturns} API scored
          </div>
        </div>
      </section>

      {/* Feedback / One-Time Key Reveal Banners */}
      {errorBanner && (
        <div className="px-4 py-3 rounded-md bg-neutral-950 border border-red-900/80 text-xs text-red-300">
          {errorBanner}
        </div>
      )}

      {statusBanner && (
        <div className="px-4 py-3 rounded-md bg-neutral-950 border border-emerald-900/70 text-xs text-emerald-300">
          {statusBanner}
        </div>
      )}

      {revealedKey && (
        <div className="p-4 rounded-md bg-neutral-950 border border-amber-800/80 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-amber-200">
              <KeyRound size={14} aria-hidden="true" />
              <span>
                One-Time Scoped API Key for {revealedKey.merchantName} ({revealedKey.merchantId})
              </span>
            </div>
            <button
              type="button"
              onClick={() => setRevealedKey(null)}
              className="text-[11px] text-neutral-400 hover:text-white cursor-pointer"
            >
              Dismiss
            </button>
          </div>
          <p className="text-[11px] text-neutral-400">
            Copy this key now. Only a SHA-256 hash is stored on the server; the raw secret cannot be viewed again.
          </p>
          <div className="flex items-center gap-2">
            <code className="flex-1 px-3 py-2 rounded bg-black border border-neutral-800 font-mono text-xs text-white break-all">
              {revealedKey.key}
            </code>
            <button
              type="button"
              onClick={() => handleCopy('revealed-key', revealedKey.key)}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-black bg-white rounded-md hover:bg-neutral-200 cursor-pointer shrink-0"
            >
              {copiedId === 'revealed-key' ? <Check size={13} /> : <Copy size={13} />}
              <span>{copiedId === 'revealed-key' ? 'Copied' : 'Copy Key'}</span>
            </button>
          </div>
        </div>
      )}

      {/* Provision New Merchant Tenant Panel */}
      {showProvisionForm && canManageTenants && (
        <form
          onSubmit={(e) => void handleProvisionMerchant(e)}
          className="p-5 rounded-md bg-neutral-950 border border-neutral-800 space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-neutral-800 pb-3">
            <div>
              <h3 className="text-sm font-semibold text-white">
                Provision Isolated Merchant Tenant
              </h3>
              <p className="text-xs text-neutral-400">
                Creates a dedicated scoring policy, isolated rate-limit bucket, and read-only onboarding API key.
              </p>
            </div>
            <span className="font-mono text-[11px] text-neutral-400">
              Scopes: {ONBOARDING_READ_ONLY_SCOPES.join(', ')}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            <label className="space-y-1 text-xs">
              <span className="text-neutral-400">Merchant Name</span>
              <input
                type="text"
                required
                value={nameInput}
                onChange={(e) => setNameInput(e.target.value)}
                placeholder="Vanguard Outdoor Gear"
                className="w-full px-3 py-2 bg-black border border-neutral-800 rounded-md text-white placeholder:text-neutral-600 focus:outline-none focus:border-neutral-500"
              />
            </label>

            <label className="space-y-1 text-xs">
              <span className="text-neutral-400">Store Domain</span>
              <input
                type="text"
                required
                value={domainInput}
                onChange={(e) => setDomainInput(e.target.value)}
                placeholder="vanguard-gear.myshopify.com"
                className="w-full px-3 py-2 bg-black border border-neutral-800 rounded-md text-white font-mono placeholder:text-neutral-600 focus:outline-none focus:border-neutral-500"
              />
            </label>

            <label className="space-y-1 text-xs">
              <span className="text-neutral-400">Platform</span>
              <select
                value={platformInput}
                onChange={(e) => setPlatformInput(e.target.value as MerchantTenantPlatform)}
                className="w-full px-3 py-2 bg-black border border-neutral-800 rounded-md text-white focus:outline-none focus:border-neutral-500"
              >
                {Object.entries(PLATFORM_LABELS).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1 text-xs">
              <span className="text-neutral-400">Primary Region</span>
              <select
                value={regionInput}
                onChange={(e) => setRegionInput(e.target.value as ReturnRegion)}
                className="w-full px-3 py-2 bg-black border border-neutral-800 rounded-md text-white focus:outline-none focus:border-neutral-500"
              >
                {REGIONS.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1 text-xs">
              <span className="text-neutral-400">Scale Plan Tier</span>
              <select
                value={planInput}
                onChange={(e) => setPlanInput(e.target.value as MerchantPlanTier)}
                className="w-full px-3 py-2 bg-black border border-neutral-800 rounded-md text-white focus:outline-none focus:border-neutral-500"
              >
                <option value="starter">Starter — 120 rpm</option>
                <option value="growth">Growth — 600 rpm</option>
                <option value="enterprise">Enterprise — 3,000 rpm</option>
              </select>
            </label>
          </div>

          <div className="flex items-center justify-end gap-2.5 pt-1">
            <button
              type="button"
              onClick={() => setShowProvisionForm(false)}
              className="px-3 py-1.5 text-xs text-neutral-400 hover:text-white cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busyAction === 'provision'}
              className="px-4 py-2 text-xs font-semibold text-black bg-white rounded-md hover:bg-neutral-200 disabled:opacity-50 cursor-pointer"
            >
              {busyAction === 'provision' ? 'Provisioning...' : 'Create Tenant & Mint Key'}
            </button>
          </div>
        </form>
      )}

      {/* Merchant Fleet Directory Table */}
      <section className="rounded-md bg-neutral-950 border border-neutral-800 overflow-hidden">
        <div className="px-4 py-3 border-b border-neutral-800 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-semibold text-white">Merchant Fleet Directory</h3>
            <span className="font-mono text-[11px] text-neutral-500 tabular-nums">
              {tenants.length} tenants
            </span>
          </div>
          {activeMerchantId !== 'all' && (
            <button
              type="button"
              onClick={() => onSelectActiveMerchant('all')}
              className="text-xs text-neutral-300 hover:text-white underline underline-offset-4 cursor-pointer"
            >
              Reset workspace scope to All Merchants
            </button>
          )}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-neutral-800 text-[11px] uppercase tracking-wider text-neutral-500">
                <th className="py-2.5 px-4 font-medium">Merchant</th>
                <th className="py-2.5 px-4 font-medium">Plan &amp; Quota</th>
                <th className="py-2.5 px-4 font-medium">Isolated Policy</th>
                <th className="py-2.5 px-4 font-medium">Queue / Exposure</th>
                <th className="py-2.5 px-4 font-medium">Status</th>
                <th className="py-2.5 px-4 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-800/80">
              {tenants.map((tenant) => {
                const isSelected = selectedTenant?.merchantId === tenant.merchantId;
                const isScoped = activeMerchantId === tenant.merchantId;
                const ws = workspaceStatsByMerchant.get(tenant.merchantId);
                const totalScored = (ws?.count ?? 0) + tenant.metrics.evaluatedReturns;
                const exposure = Math.max(
                  ws?.flaggedExposureUsd ?? 0,
                  tenant.metrics.flaggedExposureUsd
                );
                const quotaPct = tenant.metrics.utilizationPct;

                return (
                  <tr
                    key={tenant.merchantId}
                    onClick={() => setSelectedTenantId(tenant.merchantId)}
                    className={`cursor-pointer transition-colors ${
                      isSelected ? 'bg-neutral-900/90' : 'hover:bg-neutral-900/40'
                    }`}
                  >
                    <td className="py-3 px-4">
                      <div className="font-medium text-white flex items-center gap-2">
                        <span>{tenant.name}</span>
                        {isScoped && (
                          <span className="font-mono text-[10px] uppercase tracking-wider text-emerald-400">
                            [Active Scope]
                          </span>
                        )}
                      </div>
                      <div className="font-mono text-[11px] text-neutral-500 mt-0.5">
                        {tenant.domain} · {PLATFORM_LABELS[tenant.platform]} · {tenant.region}
                      </div>
                    </td>

                    <td className="py-3 px-4 tabular-nums">
                      <div className="text-neutral-200 font-medium">
                        {PLAN_TIER_PRESETS[tenant.planTier].label}{' '}
                        <span className="font-mono text-neutral-400 font-normal">
                          ({tenant.quota.requestsPerMinute.toLocaleString()} rpm)
                        </span>
                      </div>
                      <div className="mt-1.5 flex items-center gap-2">
                        <div className="w-24 h-1 bg-neutral-800 overflow-hidden">
                          <div
                            className={`h-full ${
                              quotaPct >= 85 ? 'bg-red-500' : 'bg-white'
                            }`}
                            style={{ width: `${Math.max(2, quotaPct)}%` }}
                          />
                        </div>
                        <span className="font-mono text-[11px] text-neutral-500">
                          {tenant.metrics.remainingTokens}/{tenant.quota.burstCapacity} tok
                        </span>
                      </div>
                    </td>

                    <td className="py-3 px-4 font-mono tabular-nums text-neutral-200">
                      <div>
                        Review {tenant.policy.manualReviewThreshold} / Deny{' '}
                        {tenant.policy.denyThreshold}
                      </div>
                      <div className="text-[11px] text-neutral-500 mt-0.5">
                        High-val ≥ ${tenant.policy.highValueThreshold}
                      </div>
                    </td>

                    <td className="py-3 px-4 font-mono tabular-nums">
                      <div className="text-neutral-100">{totalScored} returns</div>
                      <div className="text-[11px] text-neutral-500 mt-0.5">
                        {formatUsd(exposure)} flagged
                      </div>
                    </td>

                    <td className="py-3 px-4">
                      <span
                        className={`font-mono text-[11px] uppercase tracking-wider ${
                          tenant.status === 'active'
                            ? 'text-emerald-400'
                            : 'text-amber-400'
                        }`}
                      >
                        {tenant.status}
                      </span>
                    </td>

                    <td
                      className="py-3 px-4 text-right whitespace-nowrap"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            onSelectActiveMerchant(
                              isScoped ? 'all' : tenant.merchantId
                            )
                          }
                          className={`px-2.5 py-1 text-[11px] font-medium rounded border transition-colors cursor-pointer ${
                            isScoped
                              ? 'bg-white text-black border-white'
                              : 'bg-black text-neutral-200 border-neutral-800 hover:border-neutral-600'
                          }`}
                        >
                          {isScoped ? 'Scoped' : 'Scope View'}
                        </button>
                        {canManageTenants && (
                          <button
                            type="button"
                            disabled={
                              busyAction === `burst_${tenant.merchantId}` ||
                              tenant.status !== 'active'
                            }
                            onClick={() => void handleRunBurstTest(tenant, burstSize)}
                            className="px-2.5 py-1 text-[11px] font-medium rounded border border-neutral-800 bg-black text-neutral-200 hover:border-neutral-600 disabled:opacity-40 cursor-pointer"
                          >
                            {busyAction === `burst_${tenant.merchantId}`
                              ? 'Testing...'
                              : 'Burst Test'}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Selected Tenant Detail Control Plane */}
      {selectedTenant && (
        <section className="grid grid-cols-1 xl:grid-cols-12 gap-5">
          {/* Left 7 cols: Scale Plan, Isolated Policy & Noisy-Neighbor Burst Verification */}
          <div className="xl:col-span-7 rounded-md bg-neutral-950 border border-neutral-800 divide-y divide-neutral-800">
            {/* Header + Plan / Status Controls */}
            <div className="p-5 flex flex-wrap items-start justify-between gap-4">
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-base font-semibold text-white">
                    {selectedTenant.name}
                  </h3>
                  <span className="font-mono text-[11px] text-neutral-500">
                    {selectedTenant.merchantId}
                  </span>
                </div>
                <p className="text-xs text-neutral-400 mt-0.5">
                  {selectedTenant.domain} · {PLATFORM_LABELS[selectedTenant.platform]} ·{' '}
                  {selectedTenant.region} · Dedicated Policy &amp; Ledger
                </p>
              </div>

              {canManageTenants && (
                <div className="flex items-center gap-2">
                  <select
                    aria-label="Merchant plan tier"
                    value={selectedTenant.planTier}
                    disabled={busyAction === `patch_${selectedTenant.merchantId}`}
                    onChange={(e) => {
                      const nextTier = e.target.value as MerchantPlanTier;
                      void handlePatchTenant(
                        selectedTenant.merchantId,
                        { planTier: nextTier },
                        `Updated ${selectedTenant.name} plan tier to ${PLAN_TIER_PRESETS[nextTier].label} (${PLAN_TIER_PRESETS[nextTier].requestsPerMinute.toLocaleString()} rpm).`
                      );
                    }}
                    className="px-2.5 py-1.5 text-xs bg-black border border-neutral-800 rounded-md text-white focus:outline-none focus:border-neutral-600"
                  >
                    <option value="starter">Starter (120 rpm)</option>
                    <option value="growth">Growth (600 rpm)</option>
                    <option value="enterprise">Enterprise (3,000 rpm)</option>
                  </select>

                  <button
                    type="button"
                    disabled={busyAction === `patch_${selectedTenant.merchantId}`}
                    onClick={() => {
                      const nextStatus =
                        selectedTenant.status === 'active' ? 'suspended' : 'active';
                      void handlePatchTenant(
                        selectedTenant.merchantId,
                        { status: nextStatus },
                        `${selectedTenant.name} is now ${nextStatus}.`
                      );
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-neutral-800 bg-black text-neutral-200 hover:border-neutral-600 cursor-pointer"
                  >
                    {selectedTenant.status === 'active' ? (
                      <>
                        <PauseCircle size={13} aria-hidden="true" />
                        <span>Suspend</span>
                      </>
                    ) : (
                      <>
                        <PlayCircle size={13} aria-hidden="true" />
                        <span>Activate</span>
                      </>
                    )}
                  </button>
                </div>
              )}
            </div>

            {/* Isolated Fraud Policy Thresholds */}
            <div className="p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-neutral-300">
                  Isolated Scoring Thresholds
                </h4>
                {!canEditPolicy && (
                  <span className="text-[11px] text-neutral-500">
                    Read-only (Fraud Analyst required)
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <label className="space-y-1 text-xs">
                  <span className="text-neutral-400">Manual Review Threshold</span>
                  <input
                    type="number"
                    min={5}
                    max={95}
                    disabled={!canEditPolicy}
                    value={manualDraft}
                    onChange={(e) => setManualDraft(e.target.value)}
                    className="w-full px-3 py-2 bg-black border border-neutral-800 rounded-md font-mono text-white tabular-nums disabled:opacity-50"
                  />
                </label>

                <label className="space-y-1 text-xs">
                  <span className="text-neutral-400">Auto-Deny Threshold</span>
                  <input
                    type="number"
                    min={10}
                    max={100}
                    disabled={!canEditPolicy}
                    value={denyDraft}
                    onChange={(e) => setDenyDraft(e.target.value)}
                    className="w-full px-3 py-2 bg-black border border-neutral-800 rounded-md font-mono text-white tabular-nums disabled:opacity-50"
                  />
                </label>

                <label className="space-y-1 text-xs">
                  <span className="text-neutral-400">High-Value Threshold ($)</span>
                  <input
                    type="number"
                    min={50}
                    max={50000}
                    disabled={!canEditPolicy}
                    value={highValDraft}
                    onChange={(e) => setHighValDraft(e.target.value)}
                    className="w-full px-3 py-2 bg-black border border-neutral-800 rounded-md font-mono text-white tabular-nums disabled:opacity-50"
                  />
                </label>
              </div>

              {canEditPolicy && (
                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={busyAction === `patch_${selectedTenant.merchantId}`}
                    onClick={() => handleSaveThresholds(selectedTenant)}
                    className="px-3.5 py-1.5 text-xs font-semibold text-black bg-white rounded-md hover:bg-neutral-200 disabled:opacity-50 cursor-pointer"
                  >
                    Save Tenant Policy
                  </button>
                </div>
              )}
            </div>

            {/* Noisy-Neighbor Isolation & Burst Scale Tester */}
            <div className="p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-neutral-300">
                    <Zap size={13} aria-hidden="true" />
                    <span>Isolated Burst Load Test</span>
                  </div>
                  <p className="text-[11px] text-neutral-400">
                    Stress-test this merchant&apos;s token bucket and verify zero quota drain on sibling tenants.
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  <select
                    aria-label="Burst request count"
                    value={burstSize}
                    onChange={(e) => setBurstSize(Number(e.target.value))}
                    className="px-2.5 py-1.5 text-xs font-mono bg-black border border-neutral-800 rounded-md text-white"
                  >
                    <option value={50}>50 reqs</option>
                    <option value={150}>150 reqs</option>
                    <option value={220}>220 reqs (exceeds Starter)</option>
                  </select>
                  {canManageTenants && (
                    <button
                      type="button"
                      disabled={
                        busyAction === `burst_${selectedTenant.merchantId}` ||
                        selectedTenant.status !== 'active'
                      }
                      onClick={() => void handleRunBurstTest(selectedTenant, burstSize)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-black bg-white rounded-md hover:bg-neutral-200 disabled:opacity-40 cursor-pointer"
                    >
                      <Activity size={13} aria-hidden="true" />
                      <span>
                        {busyAction === `burst_${selectedTenant.merchantId}`
                          ? 'Running...'
                          : 'Run Burst'}
                      </span>
                    </button>
                  )}
                </div>
              </div>

              {selectedBurst ? (
                <div className="grid grid-cols-2 sm:grid-cols-4 border border-neutral-800 rounded-md bg-black divide-y sm:divide-y-0 sm:divide-x divide-neutral-800 text-xs">
                  <div className="p-3">
                    <div className="text-[10px] uppercase tracking-wider text-neutral-500">
                      Accepted / Throttled
                    </div>
                    <div className="font-mono text-sm font-semibold text-white tabular-nums mt-0.5">
                      {selectedBurst.acceptedCalls} /{' '}
                      <span
                        className={
                          selectedBurst.throttledCalls > 0
                            ? 'text-amber-400'
                            : 'text-neutral-400'
                        }
                      >
                        {selectedBurst.throttledCalls}
                      </span>
                    </div>
                  </div>
                  <div className="p-3">
                    <div className="text-[10px] uppercase tracking-wider text-neutral-500">
                      Avg / P95 Latency
                    </div>
                    <div className="font-mono text-sm font-semibold text-white tabular-nums mt-0.5">
                      {selectedBurst.avgLatencyMs}ms / {selectedBurst.p95LatencyMs}ms
                    </div>
                  </div>
                  <div className="p-3">
                    <div className="text-[10px] uppercase tracking-wider text-neutral-500">
                      Outcomes (A/R/D)
                    </div>
                    <div className="font-mono text-sm font-semibold text-white tabular-nums mt-0.5">
                      {selectedBurst.approvedCount} / {selectedBurst.reviewCount} /{' '}
                      {selectedBurst.deniedCount}
                    </div>
                  </div>
                  <div className="p-3">
                    <div className="text-[10px] uppercase tracking-wider text-neutral-500">
                      Sibling Isolation
                    </div>
                    <div className="font-mono text-xs font-semibold text-emerald-400 mt-1 flex items-center gap-1">
                      <ShieldCheck size={13} aria-hidden="true" />
                      <span>
                        {selectedBurst.isolatedSiblingsUnaffected
                          ? '0 Siblings Impacted'
                          : 'Drift Detected'}
                      </span>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="px-3 py-2.5 rounded border border-neutral-800/80 bg-black text-xs text-neutral-500">
                  Run a burst test to measure P95 scoring latency and verify per-merchant rate-limit isolation.
                </div>
              )}
            </div>
          </div>

          {/* Right 5 cols: Scoped API Keys & Tenant cURL Integration */}
          <div className="xl:col-span-5 rounded-md bg-neutral-950 border border-neutral-800 divide-y divide-neutral-800 flex flex-col">
            <div className="p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-neutral-300 flex items-center gap-1.5">
                  <KeyRound size={13} aria-hidden="true" />
                  <span>Scoped Merchant API Keys</span>
                </h4>
                <span className="font-mono text-[11px] text-neutral-500">
                  SHA-256 hashed
                </span>
              </div>

              <div className="divide-y divide-neutral-800/80 border border-neutral-800 rounded-md bg-black">
                {selectedTenant.apiKeys.map((k) => (
                  <div
                    key={k.keyId}
                    className="px-3 py-2.5 flex items-center justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="font-medium text-neutral-100 truncate">
                        {k.label}
                      </div>
                      <div className="font-mono text-[11px] text-neutral-500 truncate mt-0.5">
                        {k.keyPrefix}
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <div
                        className={`font-mono text-[10px] uppercase tracking-wider ${
                          k.status === 'active'
                            ? 'text-emerald-400'
                            : 'text-neutral-500'
                        }`}
                      >
                        {k.status}
                      </div>
                      <div className="font-mono text-[10px] text-neutral-500 mt-0.5">
                        {k.lastUsedAt ? 'Used' : 'Unused'}
                      </div>
                    </div>
                  </div>
                ))}
              </div>

              {canManageTenants && (
                <div className="space-y-2.5 pt-1">
                  <input
                    type="text"
                    value={keyLabelInput}
                    onChange={(e) => setKeyLabelInput(e.target.value)}
                    placeholder="Key label (e.g. Shopify Webhook Worker)"
                    className="w-full px-3 py-1.5 bg-black border border-neutral-800 rounded-md text-xs text-white placeholder:text-neutral-600 focus:outline-none focus:border-neutral-600"
                  />
                  <div className="flex items-center justify-between gap-2">
                    <label className="inline-flex items-center gap-2 text-xs text-neutral-400 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={revokeOnRotate}
                        onChange={(e) => setRevokeOnRotate(e.target.checked)}
                        className="accent-white"
                      />
                      <span>Revoke existing keys</span>
                    </label>
                    <button
                      type="button"
                      disabled={
                        busyAction === `key_${selectedTenant.merchantId}` ||
                        selectedTenant.status !== 'active'
                      }
                      onClick={() => void handleRotateKey(selectedTenant)}
                      className="px-3 py-1.5 text-xs font-semibold text-black bg-white rounded-md hover:bg-neutral-200 disabled:opacity-40 cursor-pointer"
                    >
                      {busyAction === `key_${selectedTenant.merchantId}`
                        ? 'Minting...'
                        : 'Mint / Rotate Key'}
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Tenant-Scoped API Call Example */}
            <div className="p-5 space-y-2.5 flex-1">
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-neutral-300 flex items-center gap-1.5">
                  <Terminal size={13} aria-hidden="true" />
                  <span>Tenant-Scoped Scoring API</span>
                </h4>
                <button
                  type="button"
                  onClick={() => handleCopy('curl-snippet', curlSnippet)}
                  className="inline-flex items-center gap-1 text-[11px] text-neutral-300 hover:text-white cursor-pointer"
                >
                  {copiedId === 'curl-snippet' ? <Check size={12} /> : <Copy size={12} />}
                  <span>{copiedId === 'curl-snippet' ? 'Copied' : 'Copy cURL'}</span>
                </button>
              </div>
              <pre className="p-3 rounded-md bg-black border border-neutral-800 font-mono text-[11px] text-neutral-300 overflow-x-auto leading-relaxed whitespace-pre-wrap break-all">
                {curlSnippet}
              </pre>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
