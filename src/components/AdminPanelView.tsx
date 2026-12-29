import { useState } from 'react';
import type { ComponentType } from 'react';
import {
  Activity,
  Building2,
  Code2,
  Lock,
  Mail,
  Plug,
  ShieldCheck,
  Send,
  SlidersHorizontal,
  Terminal,
} from 'lucide-react';
import type { Decision, ReturnRequest, RuleConfig } from '../engine/models';
import {
  canPerformMutation,
  isPlatformAdmin,
  type AuthenticatedUser,
  type WorkspaceViewId,
} from '../engine/rbac';
import type { FleetScaleSummary, MerchantTenant } from '../engine/tenants';
import { useInteractionAnalytics } from '../hooks/useInteractionAnalytics';
import { AccessControlView } from './AccessControlView';
import { AnalyticsDashboard } from './AnalyticsDashboard';
import { BatchView } from './BatchView';
import { EmailReportsView } from './EmailReportsView';
import { IntegrationView } from './IntegrationView';
import { MerchantsScaleView } from './MerchantsScaleView';
import { BillingPanel } from './BillingPanel';
import { ConnectionsPanel } from './ConnectionsPanel';
import { CustomerErasePanel } from './CustomerErasePanel';
import { RestApiView } from './RestApiView';
import { RulesAndTestsView } from './RulesAndTestsView';

export type AdminPanelTab =
  | 'access'
  | 'rules'
  | 'merchants'
  | 'analytics'
  | 'integrations'
  | 'reports';

type IntegrationsSubTab = 'rest_api' | 'integration' | 'batch' | 'connections';

interface AdminPanelTabMeta {
  id: AdminPanelTab;
  label: string;
  description: string;
  icon: ComponentType<{ size?: number; className?: string }>;
}

const ADMIN_TABS: readonly AdminPanelTabMeta[] = [
  {
    id: 'access',
    label: 'Access & Security',
    description: 'User roles, pending approvals, merchant onboarding, Google Authenticator MFA, Sandbox Rules, and erasing customer data',
    icon: ShieldCheck,
  },
  {
    id: 'rules',
    label: 'Scoring Rules & Alerts',
    description: 'Decision thresholds, 18-signal weights, automated mitigations, DENY webhooks, and policy tests',
    icon: SlidersHorizontal,
  },
  {
    id: 'merchants',
    label: 'Merchants & Quotas',
    description: 'Multi-tenant provisioning, isolated RPM quotas, per-merchant policies, and API key rotation',
    icon: Building2,
  },
  {
    id: 'analytics',
    label: 'Usage Analytics',
    description: 'Platform interaction logs, navigation journeys, search queries, and configuration change history',
    icon: Activity,
  },
  {
    id: 'integrations',
    label: 'API, RMS & Batch',
    description: 'REST API explorer, RMS webhooks & adapters, Batch JSONL CLI ingestion, and Connections (alerts, returns platform)',
    icon: Code2,
  },
  {
    id: 'reports',
    label: 'Email Reports',
    description: 'Automated daily executive digests, templates, and scheduled summary exports',
    icon: Mail,
  },
] as const;

const INTEGRATIONS_SUBTABS: ReadonlyArray<{
  id: IntegrationsSubTab;
  label: string;
  icon: ComponentType<{ size?: number; className?: string }>;
}> = [
  { id: 'rest_api', label: 'REST API Explorer', icon: Code2 },
  { id: 'integration', label: 'RMS Integration', icon: Plug },
  { id: 'batch', label: 'Batch CLI', icon: Terminal },
  { id: 'connections', label: 'Connections', icon: Send },
];

export interface AdminPanelViewProps {
  currentUser: AuthenticatedUser;
  authToken: string | null;
  config: RuleConfig;
  isDefaultConfig: boolean;
  scopedRows: Array<{ request: ReturnRequest; decision: Decision }>;
  allRows: Array<{ request: ReturnRequest; decision: Decision }>;
  tenants: MerchantTenant[];
  fleet: FleetScaleSummary;
  activeMerchantId: string;
  onUserUpdated: (updated: AuthenticatedUser) => void;
  onSessionUpgraded: (updated: AuthenticatedUser, upgradedToken: string) => void;
  onSignOut: () => void;
  onChangeConfig: (next: RuleConfig) => void;
  onResetConfig: () => void;
  onLoadSavedPolicy: (next: RuleConfig) => void;
  onSelectActiveMerchant: (merchantId: string) => void;
  onTenantsUpdated: (nextTenants: MerchantTenant[], nextFleet?: FleetScaleSummary) => void;
  onRefreshTenantsFromServer: () => Promise<void>;
  onPushToQueue: (request: ReturnRequest) => void;
  onInspectInQueue: (requestIdOrRequest: string | ReturnRequest) => void;
  onImportBatchToQueue: (imported: ReturnRequest[], replace: boolean, alreadyAudited?: boolean) => void;
}

export function AdminPanelView({
  currentUser,
  authToken,
  config,
  isDefaultConfig,
  scopedRows,
  allRows,
  tenants,
  fleet,
  activeMerchantId,
  onUserUpdated,
  onSessionUpgraded,
  onSignOut,
  onChangeConfig,
  onResetConfig,
  onLoadSavedPolicy,
  onSelectActiveMerchant,
  onTenantsUpdated,
  onRefreshTenantsFromServer,
  onPushToQueue,
  onInspectInQueue,
  onImportBatchToQueue,
}: AdminPanelViewProps) {
  const [activeTab, setActiveTab] = useState<AdminPanelTab>('access');
  const [integrationsSubTab, setIntegrationsSubTab] = useState<IntegrationsSubTab>('rest_api');
  const { trackNavigation } = useInteractionAnalytics(currentUser);

  if (!isPlatformAdmin(currentUser)) {
    return (
      <section className="bg-neutral-950 border border-neutral-800 rounded-md p-8 max-w-xl mx-auto mt-8">
        <div className="flex items-start gap-3">
          <div className="p-2 bg-black border border-neutral-800 rounded-md text-neutral-300 shrink-0">
            <Lock size={16} aria-hidden="true" />
          </div>
          <div className="space-y-2">
            <h2 className="text-sm font-semibold text-white">
              Platform Administrator Access Required
            </h2>
            <p className="text-xs text-neutral-400 leading-relaxed">
              Only the Platform Administrator may open the Admin Panel or make changes to
              workspace settings, scoring policies, merchant tenants, user access, or operational
              records. All other accounts operate in strictly read-only mode.
            </p>
          </div>
        </div>
      </section>
    );
  }

  const activeMeta = ADMIN_TABS.find((t) => t.id === activeTab) ?? ADMIN_TABS[0];

  const resolveAdminTabViewId = (tab: AdminPanelTab): WorkspaceViewId => {
    switch (tab) {
      case 'access':
        return 'access_control';
      case 'rules':
        return 'rules';
      case 'merchants':
        return 'merchants';
      case 'analytics':
        return 'analytics_dashboard';
      case 'integrations':
        return integrationsSubTab;
      case 'reports':
        return 'email_reports';
    }
  };

  const handleTabChange = (nextTab: AdminPanelTab) => {
    if (nextTab === activeTab) return;
    const nextMeta = ADMIN_TABS.find((t) => t.id === nextTab);
    trackNavigation({
      fromView: resolveAdminTabViewId(activeTab),
      toView: resolveAdminTabViewId(nextTab),
      via: 'sidebar',
      toLabel: nextMeta ? `Admin Panel · ${nextMeta.label}` : nextTab,
    });
    setActiveTab(nextTab);
  };

  return (
    <div className="space-y-5">
      {/* Unified Admin Panel Header & Tab Bar */}
      <section className="bg-neutral-950 border border-neutral-800 rounded-md">
        <div className="px-5 py-4 border-b border-neutral-800 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <ShieldCheck size={15} className="text-pink-500 shrink-0" aria-hidden="true" />
              <h2 className="text-sm font-semibold text-white tracking-tight">
                Platform Administrator Panel
              </h2>
            </div>
            <p className="text-xs text-neutral-400 mt-1">
              {activeMeta.description}
            </p>
          </div>
          <div className="text-right shrink-0">
            <div className="text-[11px] font-mono text-neutral-300">
              {currentUser.displayName || currentUser.userId}
            </div>
            <div className="text-[10px] font-mono uppercase tracking-wider text-neutral-500">
              Exclusive Change Authority · MFA Verified
            </div>
          </div>
        </div>

        {/* Consolidated Admin Activity Tabs */}
        <div
          role="tablist"
          aria-label="Admin Panel sections"
          className="px-3 py-2 flex items-center gap-1 overflow-x-auto"
        >
          {ADMIN_TABS.map((tab) => {
            const Icon = tab.icon;
            const isSelected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={isSelected}
                onClick={() => handleTabChange(tab.id)}
                className={`h-8 px-3 inline-flex items-center gap-1.5 text-xs rounded-md whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                  isSelected
                    ? 'bg-white text-black font-semibold'
                    : 'text-neutral-400 hover:text-white hover:bg-neutral-900'
                }`}
              >
                <Icon size={13} aria-hidden="true" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
      </section>

      {/* Active Admin Section */}
      {activeTab === 'access' && (
        <>
          <AccessControlView
            currentUser={currentUser}
            authToken={authToken}
            onUserUpdated={onUserUpdated}
            onSessionUpgraded={onSessionUpgraded}
            onSignOut={onSignOut}
          />
          <CustomerErasePanel authToken={authToken} tenants={tenants} />
        </>
      )}

      {activeTab === 'rules' && (
        <RulesAndTestsView
          config={config}
          authToken={authToken}
          onChangeConfig={onChangeConfig}
          onResetConfig={onResetConfig}
          isDefaultConfig={isDefaultConfig}
          evaluatedDecisions={scopedRows.map((r) => r.decision)}
          scopeId={activeMerchantId && activeMerchantId !== 'all' ? activeMerchantId : 'global'}
          scopeLabel={activeMerchantId && activeMerchantId !== 'all' ? (tenants.find((t) => t.merchantId === activeMerchantId)?.name ?? activeMerchantId) : 'All shops (default rules)'}
          canEdit={canPerformMutation(currentUser, 'rules:edit')}
          onLoadSavedPolicy={onLoadSavedPolicy}
        />
      )}

      {activeTab === 'merchants' && (
        <MerchantsScaleView
          tenants={tenants}
          fleet={fleet}
          activeMerchantId={activeMerchantId}
          allRows={allRows}
          authToken={authToken}
          canManageTenants={true}
          canEditPolicy={true}
          onSelectActiveMerchant={onSelectActiveMerchant}
          onTenantsUpdated={onTenantsUpdated}
          onRefreshFromServer={onRefreshTenantsFromServer}
        />
      )}
      {activeTab === 'merchants' && <BillingPanel authToken={authToken} tenants={tenants} />}

      {activeTab === 'analytics' && <AnalyticsDashboard currentUser={currentUser} />}

      {activeTab === 'integrations' && (
        <div className="space-y-4">
          <div className="flex items-center gap-1.5 border-b border-neutral-800 pb-3">
            {INTEGRATIONS_SUBTABS.map((sub) => {
              const SubIcon = sub.icon;
              const isSubSelected = integrationsSubTab === sub.id;
              return (
                <button
                  key={sub.id}
                  type="button"
                  onClick={() => {
                    if (sub.id !== integrationsSubTab) {
                      trackNavigation({
                        fromView: integrationsSubTab,
                        toView: sub.id,
                        via: 'sidebar',
                        toLabel: `Admin Panel · ${sub.label}`,
                      });
                      setIntegrationsSubTab(sub.id);
                    }
                  }}
                  className={`h-8 px-3 inline-flex items-center gap-1.5 text-xs rounded-md border transition-colors cursor-pointer ${
                    isSubSelected
                      ? 'bg-neutral-900 border-neutral-600 text-white font-medium'
                      : 'bg-black border-neutral-800 text-neutral-400 hover:text-white hover:border-neutral-700'
                  }`}
                >
                  <SubIcon size={13} aria-hidden="true" />
                  <span>{sub.label}</span>
                </button>
              );
            })}
          </div>

          {integrationsSubTab === 'rest_api' && (
            <RestApiView
              config={config}
              authToken={authToken}
              onSyncPolicyFromServer={onChangeConfig}
              onPushToQueue={onPushToQueue}
            />
          )}

          {integrationsSubTab === 'integration' && (
            <IntegrationView config={config} onPushToQueue={onPushToQueue} />
          )}

          {integrationsSubTab === 'batch' && (
            <BatchView
              config={config}
              shops={tenants.map((t) => ({ id: t.merchantId, name: t.name }))}
              onImportToQueue={onImportBatchToQueue}
            />
          )}
          {integrationsSubTab === 'connections' && <ConnectionsPanel authToken={authToken} tenants={tenants} />}
        </div>
      )}

      {activeTab === 'reports' && (
        <EmailReportsView
          rows={scopedRows}
          config={config}
          onInspectInQueue={onInspectInQueue}
        />
      )}
    </div>
  );
}
