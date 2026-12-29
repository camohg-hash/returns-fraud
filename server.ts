import 'dotenv/config';
import { AsyncLocalStorage } from 'node:async_hooks';
import { resolveRoutingInstruction, isCanonicalReturnRequest, validateCanonicalRequest } from './src/server/routingChecks.ts';
import { assertRequiredSecrets } from './src/server/startupChecks.ts';
import { registerRecordRoutes } from './src/server/recordRoutes.ts';
import { canSeeShop, normalizeShopId, shopLimitOf, type ShopLimit } from './src/server/shopScope.ts';
import { log, recordRequestMetric, getMetrics, setAlertSender, sendAlert, setAlertWebhookResolver, setAlertWebhookGuard } from './src/server/logger.ts';
import {
  alertWebhookUrl,
  getOutboundSettings,
  registerOutboundSettingsPersistence,
  returnsCallbackUrlFor,
  updateOutboundSettings,
} from './src/server/outboundSettings.ts';
import type { AuthenticatedUser, RbacPermission } from './src/engine/rbac.ts';
import { assertEncryptionConfigured } from './src/server/dataCrypto.ts';
import {
  closeDatabase,
  flush as flushDatabase,
  initDatabase,
  purgeExpired,
  purgeOlderThan,
  getPool,
  isDatabaseEnabled,
  registerCollection,
  registerValue,
} from './src/server/db.ts';
import { registerAuthPersistence } from './src/server/rbacAuth.ts';
import { registerTenantPersistence } from './src/server/tenantManager.ts';
import { alertDeliveryRecordsForErase, assertPublicHostResolution, registerDenyAlertPersistence, validateWebhookUrl } from './src/server/denyAlerts.ts';
import { registerAbuseAlertPersistence, routedAlertRecordsForErase } from './src/server/abuseAlerts.ts';
import { registerSandboxPersistence, violationRecordsForErase } from './src/server/sandboxRules.ts';
import { validateReturnData } from './src/engine/returnValidation.ts';
import { runSchedulerTick, sendReportNow, startReportScheduler, type SchedulerDeps } from './src/server/reportScheduler.ts';
import type { EmailReportTemplate, ReportDispatchLogEntry } from './src/engine/emailReportGenerator.ts';
import { listPolicyChanges, getPolicyChange, recordPolicyChange, registerPolicyHistoryPersistence } from './src/server/policyHistory.ts';
import { ingestWarehouseUpdates, listWarehouseUpdates, registerWarehousePersistence, warehouseRecordsForErase } from './src/server/warehouse.ts';
import {
  CURRENCIES,
  PAYMENT_METHODS,
  billingStatusFor,
  billingGraceDays,
  wasNoticeSent,
  markNoticeSent,
  PAYMENT_REMINDER_DAYS,
  getPlanPrices,
  listPaymentsFor,
  listPlanChanges,
  recordPayment,
  recordPlanChange,
  registerBillingPersistence,
  setPlanPrices,
  voidPayment,
} from './src/server/billing.ts';
import { registerWebhookReplayPersistence, signWebhook, verifyWebhook } from './src/server/webhookSecurity.ts';
import type { WebhookCheck } from './src/server/webhookSecurity.ts';
import { consumeKeyBudget, registerRateLimitPersistence } from './src/server/rateLimiter.ts';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { checkNewPassword } from './src/server/passwordPolicy.ts';
import { getAppBaseUrl, isMailConfigured, renderEmailHtml, sendEmail } from './src/server/mailer.ts';
import { GoogleGenAI } from '@google/genai';
import { registerLegalPages } from './src/server/legalPages.ts';
import { describeGeminiError, GEMINI_API_VERSION_DEFAULT } from './src/engine/geminiErrors.ts';
import { ERASE_EMAIL_REGEX, eraseInRecord, pseudonymFor, recordMatches, recordMentions, type EraseTarget } from './src/server/customerErase.ts';
import { imageUnits, registerImageUsagePersistence, releaseImageUnits, reserveImageUnits, type ImageReservation } from './src/server/imageUsage.ts';
import { IMAGE_MODEL, pickImageModel } from './src/server/imageModels.ts';
import {
  attachEvidenceImage,
  deleteEvidenceImage,
  getEvidenceImageFile,
  getEvidenceImageMeta,
  listEvidenceImages,
  parseImageDataUrl,
  saveEvidenceImage,
  type EvidenceScope,
} from './src/server/evidenceImages.ts';
import { transcribeAudio, TRANSCRIBE_MODEL, type GeminiLike } from './src/server/transcribe.ts';
import {
  ReturnsFraudAgent,
  formatCliBatch,
  formatCliLine,
} from './src/engine/agent.ts';
import {
  DEFAULT_RULE_CONFIG,
  DEFAULT_RULE_CONDITIONS,
  mergeConditions,
  RETURN_REASONS,
  resolveConditions,
  sanitizeReasonAliases,
  normalizeReasonWord,
  suggestReason,
  MITIGATION_ACTION_METADATA,
  SIGNAL_METADATA,
  validateReturnNoteInput,
} from './src/engine/models.ts';
import type {
  AutomatedMitigationRule,
  Decision,
  DecisionAction,
  MitigationActionType,
  MitigationTriggerType,
  ReturnRequest,
  ReturnRequestNote,
  RuleConfig,
  SignalDomain,
  SignalName,
} from './src/engine/models.ts';
import {
  DEFAULT_ROUTING_POLICY,
  normalizeRmsPayload,
} from './src/engine/rmsAdapter.ts';
import type {
  RmsFieldMapping,
  RmsRoutingPolicy,
} from './src/engine/rmsAdapter.ts';
import {
  REGISTERED_SOURCE_SYSTEMS,
  SYSTEM_REGISTRY_MAP,
  normalizeSystemEventPayload,
  resolveSourceSystemId,
} from './src/engine/eventHub.ts';
import type {
  ReturnEventEnvelope,
  SourceSystemId,
  SystemIngestionStats,
} from './src/engine/eventHub.ts';
import { buildOpenApiSpec } from './src/server/openapi.ts';
import { validateAudioTranscriptionPayload } from './src/engine/voiceDictation.ts';
import {
  clearAlertDeliveries,
  createDenyEmailWebhook,
  deleteDenyEmailWebhook,
  dispatchDenyEmailWebhook,
  findDenyEmailWebhook,
  listDenyEmailWebhooks,
  triggerDenyEmailWebhooks,
  updateDenyEmailWebhook,
} from './src/server/denyAlerts.ts';
import {
  clearRoutedAbuseAlerts,
  cloneAbuseAlertRoutingConfig,
  getAbuseAlertRoutingState,
  routeAbuseAlerts,
  syncAbuseAlertRoutingFromPolicy,
  updateAbuseAlertRoutingConfig,
  updateRoutedAlertStatus,
} from './src/server/abuseAlerts.ts';
import type { RoutedAlertStatus } from './src/server/abuseAlerts.ts';
import {
  consumeRateLimitToken,
  getActiveRateLimitConfig,
  getRateLimitStatus,
  resetRateLimiter,
  updateRateLimitConfig,
} from './src/server/rateLimiter.ts';
import {
  approveQrAuthSession,
  authenticateBearerToken,
  authorizePermission,
  checkAuthRateLimit,
  getPermissionMatrix,
  registerShopLookup,
  accountShopLimit,
  confirmAccountEmail,
  resetRolePermissions,
  updateRolePermissions,
  acceptInvitation,
  adminCreatePasswordReset,
  adminSignOutUser,
  VERIFICATION_ADMIN_EMAIL,
  ADMIN_EMAILS,
  ALL_ADMIN_EMAILS_TO,
  assertSessionSecretConfigured,
  checkPasswordResetToken,
  completePasswordReset,
  createInvitation,
  listAdminAlerts,
  adminAlertId,
  isAdminAlertRead,
  markAdminAlertsRead,
  listShopUserEmails,
  listInvitations,
  previewInvitation,
  revokeInvitation,
  confirmMfaEnrollment,
  createMerchantOnboarding,
  createQrAuthSession,
  extractBearerToken,
  initiateMfaEnrollment,
  isMfaVerifiedActor,
  isPlatformAdminActor,
  shopContactEmail,
  purgeStalePendingAccounts,
  issueVerificationChallenge,
  listMerchantOnboardings,
  listVisibleAccounts,
  listVisibleRbacAudit,
  loginAccount,
  pollQrAuthSession,
  recordRbacAudit,
  registerAccount,
  rejectQrAuthSession,
  revokeBearerToken,
  updateAccountRoleOrStatus,
  verifyAccountByAdmin,
  verifyGoogleIdTokenAndIssueSession,
  verifyMfaChallenge,
} from './src/server/rbacAuth.ts';
import {
  evaluateSandboxRequest,
  getActiveSandboxRules,
  getSandboxRulesSummary,
  updateSandboxRules,
} from './src/server/sandboxRules.ts';
import {
  ONBOARDING_READ_ONLY_SCOPES,
  ROLE_DEFINITIONS,
  canPerformMutation,
  hasPermission,
  isExemptOperationalRole,
} from './src/engine/rbac.ts';
import { MERCHANT_ID_REGEX } from './src/engine/tenants.ts';
import {
  authenticateTenantApiKey,
  consumeTenantQuota,
  getTenantMaxBatchSize,
  resetTenantCounters,
  getMerchantPolicy,
  setMerchantPolicy,
  getMerchantTenantById,
  listMerchantTenants,
  provisionMerchantTenant,
  recordTenantDecisionMetric,
  rotateMerchantApiKey,
  runTenantBurstLoadTest,
  updateMerchantTenant,
} from './src/server/tenantManager.ts';
import {
  analyzePromptInjection,
  buildHardenedImageGenerationRequest,
  buildSafeImageDataUrl,
  sanitizeAndScanReturnRequest,
  sanitizeModelTextOutput,
  sanitizeSingleLineText,
  sanitizeUpstreamErrorMessage,
} from './src/engine/promptSecurity.ts';

// A shop link on an account must point at a real shop.
registerShopLookup((id) => Boolean(getMerchantTenantById(id)));

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const API_VERSION = '1.2.0';
// Only the newest decisions/events are kept in memory (a cache). Everything is kept in PostgreSQL
// until the retention rule removes it (DECISION_RETENTION_DAYS, EVENT_RETENTION_DAYS).
const MAX_DECISION_LEDGER = 2000;
const MAX_EVENT_STREAM = 2000;
const DECISION_RETENTION_DAYS = Math.max(1, Number(process.env.DECISION_RETENTION_DAYS) || 730);
const EVENT_RETENTION_DAYS = Math.max(1, Number(process.env.EVENT_RETENTION_DAYS) || 90);
const MAX_PAGE_SIZE = 200;
const MAX_WEBHOOK_LOGS = 50;
// Retries within IDEMPOTENCY_TTL_MS get the first answer back. Shared by every shop, so it must be big
// enough that a busy shop cannot push out another shop's keys (which would score a retried return twice).
const MAX_IDEMPOTENCY_ENTRIES = 5000;
const IDEMPOTENCY_TTL_MS = 15 * 60_000;
const MAX_SSE_CLIENTS = 100;

const ALLOWED_ASPECT_RATIOS = new Set([
  '1:1',
  '3:4',
  '4:3',
  '9:16',
  '16:9',
  '1:4',
  '1:8',
  '4:1',
  '8:1',
]);

const ALLOWED_IMAGE_SIZES = new Set(['1K', '2K', '4K']);
const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const VALID_ACTIONS = new Set<DecisionAction>(['approve', 'manual_review', 'deny']);
const VALID_DOMAINS = new Set<SignalDomain>(['core', 'return_abuse', 'refund_fraud']);

const requestContext = new AsyncLocalStorage<{ isTest: boolean }>();

interface ApiRequest extends Request {
  rawBody?: Buffer;
  apiRequestId?: string;
  merchantId?: string;
  tenantKeyId?: string;
  /** True when a signed-in operator (not just an API key) made the call. */
  operatorVerified?: boolean;
  /** True when the signed-in operator is the MFA-verified Platform Administrator. */
  operatorAdmin?: boolean;
  operatorId?: string;
  /** Console/trial data: saved, but marked as test and never counted as real shop activity. */
  isTestData?: boolean;
  /** Set for API-console calls: the signed-in person they are counted against. */
  consoleUserId?: string;
}

interface WebhookDeliveryLog {
  id: string;
  received_at: string;
  source: string;
  request_id: string;
  action: Decision['action'];
  risk_score: number;
  total_value: number;
  routing_action: string;
  latency_ms: number;
  signals: string[];
  normalized_request: ReturnRequest;
}

interface DecisionLedgerRecord {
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
  /** Which shop's API key sent this return (null for the platform key). */
  merchant_id?: string | null;
  /** API-02: trial data sent from the console. Never counted as real shop activity. */
  is_test?: boolean;
}

interface CachedIdempotencyResponse {
  status: number;
  body: Record<string, unknown>;
  expiresAt: number;
}

// Active server-side scoring policy (mutable via PUT /api/v1/policy)
let activePolicy: RuleConfig = {
  ...DEFAULT_RULE_CONFIG,
  returnAbuseAutomation: {
    ...DEFAULT_RULE_CONFIG.returnAbuseAutomation,
    autoDenySignals: [...DEFAULT_RULE_CONFIG.returnAbuseAutomation.autoDenySignals],
  },
  abuseAlertRouting: cloneAbuseAlertRoutingConfig(DEFAULT_RULE_CONFIG.abuseAlertRouting),
  automatedMitigations: DEFAULT_RULE_CONFIG.automatedMitigations.map((r) => ({ ...r })),
  weights: { ...DEFAULT_RULE_CONFIG.weights },
};

const webhookLogs: WebhookDeliveryLog[] = [];
const decisionLedger: DecisionLedgerRecord[] = [];
const eventStreamLog: ReturnEventEnvelope[] = [];
const seenEventIds = new Map<string, ReturnEventEnvelope>();
// Cross-system customer return history keyed by normalized email / customer_id
const customerEventHistory = new Map<string, ReturnRequest[]>();
const sseClients = new Set<Response>();
/** Shop each live-stream listener is limited to (not set or null = all shops). */
const sseShopLimits = new WeakMap<Response, ShopLimit>();
const idempotencyCache = new Map<string, CachedIdempotencyResponse>();
const MAX_NOTES = 5000;
/** Customers whose recent returns are remembered for repeat-return checks (all shops together). */
const MAX_CUSTOMER_HISTORY = 2000;
const collaborativeNotes: ReturnRequestNote[] = [];

// Screen data that used to live in the browser (see /api/workspace/*).
interface WorkspaceItem {
  key: string; // "<kind>:<id>"
  kind: string;
  id: string;
  ownerUserId: string;
  data: unknown;
  createdAt: string;
  updatedAt: string;
  /** Shop that saved it; null = the Platform Administrator. Missing on older items. */
  shopId?: ShopLimit;
}
const workspaceItems = new Map<string, WorkspaceItem>();

// =========================================================================
// DATABASE PERSISTENCE for the stores defined in this file. See src/server/db.ts.
// =========================================================================
function registerServerPersistence(): void {
  registerCollection<DecisionLedgerRecord>({
    table: 'decisions',
    id: (r) => r.decision_id,
    extraColumns: ['request_id', 'merchant_id', 'source', 'action', 'risk_score', 'scored_at'],
    extra: (r) => [
      r.request_id,
      r.request?.merchant_id ?? null,
      r.source,
      r.decision?.action ?? null,
      r.decision?.risk_score ?? null,
      r.scored_at,
    ],
    immutable: true,
    keepWhenTrimmed: true,
    read: () => decisionLedger,
    hydrate: (rows) => {
      decisionLedger.length = 0;
      decisionLedger.push(...rows.slice(0, MAX_DECISION_LEDGER));
    },
    loadLimit: MAX_DECISION_LEDGER,
  });

  registerCollection<ReturnEventEnvelope>({
    table: 'return_events',
    id: (e) => e.event_id,
    extraColumns: ['source_system', 'decision_id', 'received_at'],
    extra: (e) => [e.source_system, e.decision_id, e.received_at],
    immutable: true,
    keepWhenTrimmed: true,
    read: () => eventStreamLog,
    hydrate: (rows) => {
      eventStreamLog.length = 0;
      seenEventIds.clear();
      for (const e of rows.slice(0, MAX_EVENT_STREAM)) {
        eventStreamLog.push(e);
        seenEventIds.set(e.event_id, e);
      }
    },
    loadLimit: MAX_EVENT_STREAM,
  });

  registerCollection<WebhookDeliveryLog>({
    table: 'webhook_logs',
    id: (l) => l.id,
    immutable: true,
    read: () => webhookLogs,
    hydrate: (rows) => {
      webhookLogs.length = 0;
      webhookLogs.push(...rows.slice(0, MAX_WEBHOOK_LOGS));
    },
    loadLimit: MAX_WEBHOOK_LOGS,
  });

  registerCollection<CachedIdempotencyResponse & { key: string }>({
    table: 'idempotency_keys',
    id: (e) => e.key,
    extraColumns: ['expires_at'],
    extra: (e) => [new Date(e.expiresAt).toISOString()],
    immutable: true,
    read: () => {
      const now = Date.now();
      for (const [k, v] of idempotencyCache) if (v.expiresAt < now) idempotencyCache.delete(k);
      return Array.from(idempotencyCache, ([key, v]) => ({ key, ...v }));
    },
    hydrate: (rows) => {
      idempotencyCache.clear();
      const now = Date.now();
      for (const { key, ...entry } of rows) {
        if (entry.expiresAt >= now) idempotencyCache.set(key, entry);
      }
    },
    orderBy: 'seq ASC',
  });

  registerCollection<{ key: string; requests: ReturnRequest[] }>({
    table: 'customer_history',
    id: (e) => e.key,
    read: () => Array.from(customerEventHistory, ([key, requests]) => ({ key, requests })),
    hydrate: (rows) => {
      customerEventHistory.clear();
      for (const e of rows) customerEventHistory.set(e.key, e.requests);
    },
    orderBy: 'seq ASC',
  });

  registerCollection<ReturnRequestNote>({
    table: 'return_notes',
    id: (n) => n.noteId,
    extraColumns: ['request_id', 'author_user_id'],
    extra: (n) => [n.requestId, n.authorUserId],
    immutable: true,
    read: () => collaborativeNotes,
    hydrate: (rows) => {
      collaborativeNotes.length = 0;
      collaborativeNotes.push(...rows.slice(0, MAX_NOTES));
    },
    loadLimit: MAX_NOTES,
  });

  registerCollection<WorkspaceItem>({
    table: 'workspace_items',
    id: (w) => w.key,
    extraColumns: ['kind', 'item_id', 'owner_user_id'],
    extra: (w) => [w.kind, w.id, w.ownerUserId],
    read: () => Array.from(workspaceItems.values()),
    hydrate: (rows) => {
      workspaceItems.clear();
      for (const w of rows) workspaceItems.set(w.key, w);
    },
    orderBy: 'seq ASC',
  });

  registerValue<RuleConfig>({
    key: 'active_policy',
    read: () => activePolicy,
    hydrate: (v) => {
      activePolicy = { ...DEFAULT_RULE_CONFIG, ...v };
    },
  });
}

/** Events the listener may see (null = all shops). */
function eventsFor(limit: ShopLimit): ReturnEventEnvelope[] {
  return limit === null ? eventStreamLog : eventStreamLog.filter((e) => canSeeShop(limit, e.normalized_request?.merchant_id));
}

function buildSystemStats(limit: ShopLimit = null): SystemIngestionStats[] {
  const counts = new Map<
    SourceSystemId,
    {
      events_received: number;
      approved: number;
      manual_review: number;
      denied: number;
      total_value: number;
      last_event_at: string | null;
    }
  >();

  for (const sys of REGISTERED_SOURCE_SYSTEMS) {
    counts.set(sys.id, {
      events_received: 0,
      approved: 0,
      manual_review: 0,
      denied: 0,
      total_value: 0,
      last_event_at: null,
    });
  }

  for (const ev of eventsFor(limit)) {
    const stat = counts.get(ev.source_system);
    if (!stat) continue;
    stat.events_received += 1;
    if (ev.decision.action === 'approve') stat.approved += 1;
    else if (ev.decision.action === 'manual_review') stat.manual_review += 1;
    else stat.denied += 1;
    stat.total_value = Number((stat.total_value + ev.decision.total_value).toFixed(2));
    if (!stat.last_event_at || ev.received_at > stat.last_event_at) {
      stat.last_event_at = ev.received_at;
    }
  }

  return REGISTERED_SOURCE_SYSTEMS.map((sys) => {
    const s = counts.get(sys.id)!;
    return {
      id: sys.id,
      name: sys.name,
      category: sys.category,
      event_type: sys.event_type,
      transport: sys.transport,
      description: sys.description,
      ...s,
    };
  });
}

function broadcastSseEvent(eventName: string, data: unknown): void {
  const frame = `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
  const eventShop = (data as { event?: ReturnEventEnvelope })?.event?.normalized_request?.merchant_id;
  for (const client of sseClients) {
    const limit = sseShopLimits.get(client) ?? null;
    let out = frame;
    if (limit !== null) {
      if (eventName === 'return_event:scored') {
        if (!canSeeShop(limit, eventShop)) continue;
        out = `event: ${eventName}\ndata: ${JSON.stringify({ ...(data as object), systems: buildSystemStats(limit) })}\n\n`;
      } else {
        continue; // alerts and other broadcasts cover all shops: administrator only
      }
    }
    try {
      client.write(out);
    } catch {
      sseClients.delete(client);
    }
  }
}

function getCustomerCorrelationKey(reqObj: ReturnRequest): string {
  const shop = normalizeShopId(reqObj.merchant_id);
  const email = reqObj.customer?.email?.trim().toLowerCase();
  if (email && email !== 'unknown@example.com') {
    return `${shop}|email:${email}`;
  }
  return `${shop}|cid:${reqObj.customer?.customer_id ?? 'unknown'}`;
}

function enrichWithCrossSystemHistory(reqObj: ReturnRequest): {
  enriched: ReturnRequest;
  priorCount: number;
} {
  const key = getCustomerCorrelationKey(reqObj);
  const existing = customerEventHistory.get(key) ?? [];
  const prior = existing.filter((item) => item.request_id !== reqObj.request_id);
  const mergedHistory = [...(reqObj.history ?? []), ...prior].slice(0, 25);
  return {
    enriched: mergedHistory.length > 0 ? { ...reqObj, history: mergedHistory } : reqObj,
    priorCount: prior.length,
  };
}

function appendCustomerHistory(reqObj: ReturnRequest): void {
  const key = getCustomerCorrelationKey(reqObj);
  const existing = customerEventHistory.get(key) ?? [];
  if (existing.some((item) => item.request_id === reqObj.request_id)) return;
  // Store lightweight snapshot (without nested history) to prevent recursive growth
  const snapshot: ReturnRequest = { ...reqObj, history: undefined };
  const next = [snapshot, ...existing].slice(0, 20);
  // Moved to the end, so the customers seen least recently are the ones dropped when it is full.
  customerEventHistory.delete(key);
  customerEventHistory.set(key, next);
  if (customerEventHistory.size > MAX_CUSTOMER_HISTORY) {
    const oldest = customerEventHistory.keys().next().value;
    if (oldest) customerEventHistory.delete(oldest);
  }
}

function emitUnifiedReturnEvent(params: {
  eventId?: string;
  sourceSystem: SourceSystemId;
  sourceName: string;
  eventType: string;
  latencyMs: number;
  crossSystemHistoryCount: number;
  decisionId: string;
  routingAction: string;
  decision: Decision;
  normalizedRequest: ReturnRequest;
}): ReturnEventEnvelope {
  const eventId =
    params.eventId?.trim().slice(0, 100) ||
    `evt_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;

  const envelope: ReturnEventEnvelope = {
    event_id: eventId,
    source_system: params.sourceSystem,
    source_name: params.sourceName,
    event_type: params.eventType,
    received_at: new Date().toISOString(),
    latency_ms: params.latencyMs,
    cross_system_history_count: params.crossSystemHistoryCount,
    decision_id: params.decisionId,
    request_id: params.decision.request_id,
    routing_action: params.routingAction,
    cli: formatCliLine(params.decision),
    decision: params.decision,
    normalized_request: params.normalizedRequest,
    gift_card_load: params.decision.gift_card_load_event,
    money_order_event: params.decision.money_order_event,
    ml_features: params.decision.ml_features,
    ml_assessment: params.decision.ml_assessment,
  };

  eventStreamLog.unshift(envelope);
  seenEventIds.set(eventId, envelope);
  if (eventStreamLog.length > MAX_EVENT_STREAM) {
    const removed = eventStreamLog.pop();
    if (removed) seenEventIds.delete(removed.event_id);
  }

  appendCustomerHistory(params.normalizedRequest);
  broadcastSseEvent('return_event:scored', {
    event: envelope,
    systems: buildSystemStats(),
  });
  return envelope;
}

// Two ways to reach Google's AI models, chosen by GOOGLE_CLOUD_PROJECT:
// - set: Vertex AI (the Agent Platform API), billed to the project's Google Cloud billing account.
// - not set: the Gemini API (AI Studio), billed to AI Studio prepaid credit.
const VERTEX_PROJECT = (process.env.GOOGLE_CLOUD_PROJECT ?? '').trim();
const VERTEX_LOCATION = (process.env.GOOGLE_CLOUD_LOCATION ?? '').trim() || 'global';
const USE_VERTEX = VERTEX_PROJECT.length > 0;
// Vertex AI serves these models on v1; the Gemini API only on v1beta. GEMINI_API_VERSION overrides both.
const GEMINI_API_VERSION =
  (process.env.GEMINI_API_VERSION ?? '').trim() || (USE_VERTEX ? 'v1' : GEMINI_API_VERSION_DEFAULT);
// Image models: see src/server/imageModels.ts (low-cost for 1K, larger model for 2K/4K).

function createGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  if (USE_VERTEX) {
    return new GoogleGenAI({
      vertexai: true,
      project: VERTEX_PROJECT,
      location: VERTEX_LOCATION,
      apiKey,
      httpOptions: { apiVersion: GEMINI_API_VERSION },
    });
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      apiVersion: GEMINI_API_VERSION,
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

type ShopResolution =
  | { ok: true; merchantId: string | undefined }
  | { ok: false; status: number; code: string; message: string };

/**
 * Decides which shop a return belongs to (API-12 / API-14).
 * - A shop API key (or X-Merchant-Id header) sets the shop; a different shop named in the return is refused.
 * - Otherwise the return must name a shop that exists (404) and is not suspended (403).
 * - A return with no shop is refused (400), except for a signed-in operator testing in the console.
 */
function resolveReturnShop(req: ApiRequest, item: unknown): ShopResolution {
  const rawId = (item as { merchant_id?: unknown } | null)?.merchant_id;
  const named = typeof rawId === 'string' ? rawId.trim().toLowerCase() : '';
  if (rawId !== undefined && rawId !== null && rawId !== '' && typeof rawId !== 'string') {
    return { ok: false, status: 400, code: 'INVALID_MERCHANT_ID', message: 'merchant_id must be text.' };
  }
  if (named && !MERCHANT_ID_REGEX.test(named)) {
    return { ok: false, status: 400, code: 'INVALID_MERCHANT_ID', message: `merchant_id "${named.slice(0, 40)}" is not a valid shop ID.` };
  }
  if (req.merchantId) {
    if (named && named !== req.merchantId) {
      return {
        ok: false,
        status: 403,
        code: 'MERCHANT_MISMATCH',
        message: `This key belongs to shop "${req.merchantId}" but the return names shop "${named}".`,
      };
    }
    return { ok: true, merchantId: req.merchantId };
  }
  if (!named) {
    if (req.operatorVerified) return { ok: true, merchantId: undefined };
    return {
      ok: false,
      status: 400,
      code: 'MERCHANT_REQUIRED',
      message: 'merchant_id is required. Use a shop API key, send X-Merchant-Id, or put merchant_id in the return.',
    };
  }
  const shop = getMerchantTenantById(named);
  if (!shop) {
    return { ok: false, status: 404, code: 'TENANT_NOT_FOUND', message: `Unknown merchant tenant "${named}".` };
  }
  if (shop.status === 'suspended') {
    return {
      ok: false,
      status: 403,
      code: 'TENANT_SUSPENDED',
      message: `Merchant tenant "${shop.name}" is suspended and cannot process API requests.`,
    };
  }
  const bill = billingStatusFor(shop.merchantId);
  if (bill.blocked) {
    return { ok: false, status: 402, code: 'PAYMENT_OVERDUE', message: paymentBlockMessage(shop.name, bill.paidUntil) };
  }
  return { ok: true, merchantId: shop.merchantId };
}

type PreparedReturn =
  | { ok: true; merchantId: string | undefined; config: RuleConfig }
  | { ok: false; status: number; code: string; message: string };

/**
 * ONE function every scoring route uses (SCORE-08, SCORE-09, SCORE-10):
 *  1. finds the shop of the return (see resolveReturnShop),
 *  2. loads the SAVED rules of that shop (or the platform rules when there is no shop),
 *  3. refuses rules sent inside the request (only a signed-in operator may try other rules, for testing),
 *  4. turns the reason into a standard one using the shop's own words.
 */
function prepareReturn(req: ApiRequest, item: unknown, bodyConfig: unknown): PreparedReturn {
  const shop = resolveReturnShop(req, item);
  if (!shop.ok) return shop;
  const saved = getMerchantPolicy(shop.merchantId) ?? activePolicy;
  let config = saved;
  if (bodyConfig !== undefined && bodyConfig !== null) {
    if (!req.operatorVerified) {
      return {
        ok: false,
        status: 400,
        code: 'CONFIG_NOT_ALLOWED',
        message: 'Scoring rules cannot be sent with a return. Remove "config"; the saved rules of the shop are always used.',
      };
    }
    config = sanitizeRuleConfig(bodyConfig, saved) ?? saved;
  }
  if (item && typeof item === 'object' && typeof (item as { reason?: unknown }).reason === 'string') {
    const word = normalizeReasonWord((item as { reason: string }).reason);
    const alias = saved.reasonAliases?.[word];
    if (alias) (item as { reason: string }).reason = alias;
    else if ((RETURN_REASONS as readonly string[]).includes(word)) (item as { reason: string }).reason = word;
  }
  return { ok: true, merchantId: shop.merchantId, config };
}

function getRequestId(req: ApiRequest): string {
  return req.apiRequestId ?? `req_${crypto.randomBytes(6).toString('hex')}`;
}

function sendApiError(
  req: ApiRequest,
  res: Response,
  status: number,
  errorCode: string,
  message: string,
  details?: string[]
): void {
  const payload: Record<string, unknown> = {
    error: message,
    error_code: errorCode,
    request_id: getRequestId(req),
  };
  if (details && details.length > 0) {
    payload.details = details;
  }
  res.status(status).json(payload);
}

function resolveBaseUrl(req: Request): string {
  const configured = process.env.APP_URL?.trim();
  if (configured && configured !== 'MY_APP_URL') {
    return configured.replace(/\/+$/, '');
  }
  const forwardedProto = req.header('x-forwarded-proto')?.split(',')[0]?.trim();
  const proto = forwardedProto || req.protocol || 'http';
  const host = req.header('x-forwarded-host') || req.header('host') || 'localhost:3000';
  return `${proto}://${host}`;
}

function getAllowedCorsOrigins(req: Request): Set<string> {
  const origins = new Set<string>();
  const rawList = process.env.CORS_ALLOWED_ORIGINS?.trim();
  if (rawList) {
    for (const entry of rawList.split(',')) {
      const cleaned = entry.trim().replace(/\/+$/, '');
      if (cleaned && cleaned !== '*') {
        origins.add(cleaned);
      }
    }
  }
  const configuredAppUrl = process.env.APP_URL?.trim();
  if (configuredAppUrl && configuredAppUrl !== 'MY_APP_URL') {
    try {
      origins.add(new URL(configuredAppUrl).origin);
    } catch {
      // ignore invalid APP_URL
    }
  }
  const host = req.header('x-forwarded-host') || req.header('host');
  if (host) {
    origins.add(`https://${host}`);
    origins.add(`http://${host}`);
  }
  return origins;
}

function timingSafeStringMatch(expected: string, provided: string): boolean {
  const expectedBuf = Buffer.from(expected, 'utf8');
  const providedBuf = Buffer.from(provided, 'utf8');
  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

function extractApiKey(req: Request): string | null {
  const authHeader = req.header('authorization')?.trim();
  if (authHeader && /^bearer\s+/i.test(authHeader)) {
    const token = authHeader.replace(/^bearer\s+/i, '').trim();
    if (token) return token;
  }
  const headerKey = req.header('x-api-key')?.trim();
  return headerKey || null;
}

/** Billing items for the administrator's notifications: shops due soon and shops blocked. */
function billingAlertItems(): Array<{ id: string; kind: 'billing'; title: string; detail: string; created_at: string }> {
  const items: Array<{ id: string; kind: 'billing'; title: string; detail: string; created_at: string }> = [];
  for (const t of listMerchantTenants().tenants) {
    const b = billingStatusFor(t.merchantId);
    if (!b.paidUntil) continue;
    if (b.blocked) {
      items.push({
        id: `event:billing:${t.merchantId}:${b.paidUntil}:blocked`,
        kind: 'billing',
        title: 'Shop blocked: payment overdue',
        detail: `${t.name}: paid until ${b.paidUntil}, blocked since ${b.blockedSince}. Record a payment to unblock it.`,
        created_at: `${b.blockedSince}T00:00:00.000Z`,
      });
    } else if (b.daysLeft !== null && b.daysLeft >= 0 && b.daysLeft <= PAYMENT_REMINDER_DAYS) {
      const startMs = Date.parse(`${b.paidUntil}T00:00:00Z`) - PAYMENT_REMINDER_DAYS * 86_400_000;
      items.push({
        id: `event:billing:${t.merchantId}:${b.paidUntil}:due`,
        kind: 'billing',
        title: `Payment due in ${b.daysLeft} day${b.daysLeft === 1 ? '' : 's'}`,
        detail: `${t.name}: paid until ${b.paidUntil}.`,
        created_at: new Date(startMs).toISOString(),
      });
    }
  }
  return items;
}

/**
 * Payment emails (runs every few hours): a reminder to the shop's people 7 days before the paid
 * period ends, and a notice to the shop and the administrators when the shop gets blocked.
 * Each is sent once per paid period; nothing is marked sent while email is not set up.
 */
async function runPaymentNotices(): Promise<void> {
  if (!isMailConfigured()) return;
  const base = getAppBaseUrl();
  const contact = VERIFICATION_ADMIN_EMAIL;
  for (const t of listMerchantTenants().tenants) {
    if (t.status === 'suspended') continue;
    const b = billingStatusFor(t.merchantId);
    if (!b.paidUntil || b.daysLeft === null) continue;
    const shopEmails = listShopUserEmails(t.merchantId);
    if (b.blocked) {
      const key = `${t.merchantId}:${b.paidUntil}:blocked`;
      if (wasNoticeSent(key)) continue;
      const subject = `${t.name} is blocked: payment overdue`;
      const lines = [
        paymentBlockMessage(t.name, b.paidUntil),
        'Return scoring and API calls for this shop are stopped until the payment is recorded.',
      ];
      let sent = false;
      if (shopEmails.length) {
        sent = (await sendEmail({
          to: shopEmails.join(', '),
          subject: `[Tudu] ${subject}`,
          text: [...lines, base ? `Open the app: ${base}` : ''].filter(Boolean).join('\n\n'),
          html: renderEmailHtml(subject, lines, base ? { label: 'Open Tudu', url: base } : undefined),
        })) || sent;
      }
      if (ALL_ADMIN_EMAILS_TO) {
        const adminLines = [`${t.name} was blocked on ${b.blockedSince}: its paid period ended on ${b.paidUntil}.`, 'Record the payment in Admin Panel → Billing to unblock it.'];
        sent = (await sendEmail({
          to: ALL_ADMIN_EMAILS_TO,
          subject: `[Tudu] ${subject}`,
          text: adminLines.join('\n\n'),
          html: renderEmailHtml(subject, adminLines),
        })) || sent;
      }
      if (sent) markNoticeSent(key);
    } else if (b.daysLeft >= 0 && b.daysLeft <= PAYMENT_REMINDER_DAYS && shopEmails.length) {
      const key = `${t.merchantId}:${b.paidUntil}:due`;
      if (wasNoticeSent(key)) continue;
      const blockFrom = new Date(Date.parse(`${b.paidUntil}T00:00:00Z`) + (1 + billingGraceDays()) * 86_400_000).toISOString().slice(0, 10);
      const subject = `Payment due in ${b.daysLeft} day${b.daysLeft === 1 ? '' : 's'} for ${t.name}`;
      const lines = [
        `Your Tudu plan for ${t.name} is paid until ${b.paidUntil}.`,
        `Please renew before then. If no payment is recorded, the shop will be blocked from ${blockFrom} and returns cannot be scored until it is renewed.`,
        contact ? `To renew, contact the administrator at ${contact}.` : 'To renew, contact the administrator.',
      ];
      const ok = await sendEmail({
        to: shopEmails.join(', '),
        subject: `[Tudu] ${subject}`,
        text: [...lines, base ? `Open the app: ${base}` : ''].filter(Boolean).join('\n\n'),
        html: renderEmailHtml(subject, lines, base ? { label: 'Open Tudu', url: base } : undefined),
      });
      if (ok) markNoticeSent(key);
    }
  }
}

/** Why a shop's API calls are refused when its payment is overdue (shown to the shop and in the API error). */
function paymentBlockMessage(shopName: string, paidUntil: string | null): string {
  const contact = VERIFICATION_ADMIN_EMAIL ? ` (${VERIFICATION_ADMIN_EMAIL})` : '';
  return (
    `Shop "${shopName}" is blocked because its payment is overdue: the paid period ended on ${paidUntil ?? 'an earlier date'}. ` +
    `Returns cannot be scored until the next payment is recorded. Contact the administrator${contact} to renew; ` +
    `access comes back as soon as the payment is recorded.`
  );
}

/** Plain titles for the security events shown in the administrator's alerts. */
const ADMIN_ALERT_TITLES: Record<string, string> = {
  account_locked: 'Account locked',
  ip_blocked: 'Address blocked',
  invitation_failed: 'Invitation failed',
  password_reset_requested: 'Password reset requested',
};

function getConfiguredSecret(name: string): string | null {
  const raw = process.env[name]?.trim();
  if (!raw) return null;
  const unquoted = raw.replace(/^(['"])(.*)\1$/, '$2').trim();
  if (!unquoted || /^MY_[A-Z0-9_]+$/.test(unquoted)) {
    return null;
  }
  return unquoted;
}

function verifyApiKey(req: Request): boolean {
  const configuredKey = getConfiguredSecret('FRAUD_AGENT_API_KEY');
  if (!configuredKey) {
    // Without the platform key the API is open only on a developer's computer; in production it is closed.
    return process.env.NODE_ENV !== 'production';
  }
  const provided = extractApiKey(req);
  if (!provided) {
    return false;
  }
  return timingSafeStringMatch(configuredKey, provided);
}

function checkWebhook(req: ApiRequest): WebhookCheck {
  const secret = getConfiguredSecret('RMS_WEBHOOK_SECRET');
  if (!secret) return { ok: true };
  return verifyWebhook(secret, req.rawBody ?? Buffer.from(''), {
    signature: req.header('x-webhook-signature') || undefined,
    timestamp: req.header('x-webhook-timestamp') || undefined,
    id: req.header('x-webhook-id') || undefined,
  });
}

/** How many returns a call carries (one token is taken per return, SHOP-07). */
/** Returns this call sends, for the plan's monthly limit: only calls that carry returns count, never reads. */
const RETURN_CARRYING_PATHS = new Set(['/returns/score', '/returns/batch', '/events', '/events/batch', '/webhooks/rms']);
function monthlyReturnsInCall(req: Request): number {
  if (req.method !== 'POST' || !RETURN_CARRYING_PATHS.has(req.path.replace(/\/+$/, ''))) return 0;
  return returnsInCall(req);
}

function returnsInCall(req: Request): number {
  if (req.method !== 'POST') return 1;
  const body = req.body as unknown;
  const len = (v: unknown) => (Array.isArray(v) ? v.length : 0);
  let n = 0;
  if (req.path === '/returns/batch') {
    n = Array.isArray(body)
      ? body.length
      : len((body as Record<string, unknown> | null)?.requests) || len((body as Record<string, unknown> | null)?.payloads);
  } else if (req.path === '/events/batch') {
    n = Array.isArray(body) ? body.length : len((body as Record<string, unknown> | null)?.events);
  }
  return Math.max(1, n);
}

// API-03: the caller's address is the real connection address. Express only reads X-Forwarded-For when
// 'trust proxy' is set (TRUSTED_PROXIES, or one hop in production behind https), so a caller cannot invent it.
function getClientIp(req: Request): string {
  return req.ip || req.socket.remoteAddress || 'unknown';
}

/**
 * Who a /api/v1 call is counted against for rate limits. Calls from the API console come from this server
 * itself (127.0.0.1) with the master key, so they are counted per signed-in person instead; otherwise every
 * console user would share one allowance.
 */
function getRateIdentity(req: Request): { bucket: string; consoleUserId: string | null } {
  const remote = req.socket.remoteAddress ?? '';
  const fromThisServer = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
  const opToken = (req.header('x-operator-token') || '').trim();
  if (fromThisServer && opToken) {
    const op = authenticateBearerToken(opToken);
    if (op) return { bucket: `console:${op.uid}`, consoleUserId: op.uid };
  }
  return { bucket: getClientIp(req), consoleUserId: null };
}

function getIdempotencyKey(req: Request): string | null {
  const raw = req.header('idempotency-key')?.trim();
  if (!raw) return null;
  if (raw.length > 128) return null;
  return raw;
}

/** SCORE-05: a return that was already scored cannot be scored (and recorded) a second time. */
async function findAlreadyScored(requestIds: string[], merchantId: string | null | undefined): Promise<Set<string>> {
  const mid = merchantId ?? null;
  const found = new Set<string>();
  for (const e of decisionLedger) {
    if (requestIds.includes(e.request_id) && (e.merchant_id ?? null) === mid) found.add(e.request_id);
  }
  // Older decisions are only in PostgreSQL.
  const rest = requestIds.filter((id) => !found.has(id));
  if (rest.length > 0) {
    const r = await getPool().query(
      'SELECT DISTINCT request_id FROM decisions WHERE request_id = ANY($1::text[]) AND merchant_id IS NOT DISTINCT FROM $2',
      [rest, mid]
    );
    for (const row of r.rows) found.add(String(row.request_id));
  }
  return found;
}
async function isRequestIdAlreadyScored(requestId: string, merchantId: string | null | undefined): Promise<boolean> {
  return (await findAlreadyScored([requestId], merchantId)).has(requestId);
}

function requireIdempotencyKey(req: Request, res: Response): boolean {
  if (getIdempotencyKey(req)) return true;
  sendApiError(
    req,
    res,
    400,
    'IDEMPOTENCY_KEY_REQUIRED',
    'The Idempotency-Key header is required (1 to 128 characters). Use one unique value per return, and send the same value when you retry.'
  );
  return false;
}

function lookupIdempotentResponse(cacheKey: string): CachedIdempotencyResponse | null {
  const entry = idempotencyCache.get(cacheKey);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    idempotencyCache.delete(cacheKey);
    return null;
  }
  return entry;
}

function storeIdempotentResponse(
  cacheKey: string,
  status: number,
  body: Record<string, unknown>
): void {
  if (idempotencyCache.size >= MAX_IDEMPOTENCY_ENTRIES) {
    // Expired answers go first; only if it is still full is the oldest live one dropped.
    const now = Date.now();
    for (const [k, v] of idempotencyCache) if (v.expiresAt < now) idempotencyCache.delete(k);
    if (idempotencyCache.size >= MAX_IDEMPOTENCY_ENTRIES) {
      const oldestKey = idempotencyCache.keys().next().value;
      if (oldestKey) idempotencyCache.delete(oldestKey);
    }
  }
  idempotencyCache.set(cacheKey, {
    status,
    body,
    expiresAt: Date.now() + IDEMPOTENCY_TTL_MS,
  });
}

const ALLOWED_ABUSE_SIGNALS = new Set([
  'wardrobing_pattern',
  'bracketing_abuse',
  'policy_window_gaming',
  'cross_account_ring',
  'serial_returner_abuse',
]);

const ALLOWED_MITIGATION_ACTIONS = new Set<MitigationActionType>(
  Object.keys(MITIGATION_ACTION_METADATA) as MitigationActionType[]
);
const ALLOWED_MITIGATION_TRIGGERS = new Set<MitigationTriggerType>([
  'signal',
  'domain',
  'risk_band',
]);
const ALLOWED_SIGNAL_NAMES = new Set<SignalName>(
  Object.keys(SIGNAL_METADATA) as SignalName[]
);

// Written without TypeScript-only syntax so plain `node server.ts` can run it.
class PolicyValidationError extends Error {
  readonly problems: string[];
  constructor(problems: string[]) {
    super(problems.join(' '));
    this.problems = problems;
  }
}

function sanitizeRuleConfig(
  input: unknown,
  base: RuleConfig = activePolicy,
  strict = false
): RuleConfig | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined;
  const raw = input as Record<string, unknown>;
  const merged: RuleConfig = {
    manualReviewThreshold: base.manualReviewThreshold,
    denyThreshold: base.denyThreshold,
    highValueThreshold: base.highValueThreshold,
    serialSwapMinPrice: base.serialSwapMinPrice,
    returnAbuseAutomation: {
      ...base.returnAbuseAutomation,
      autoDenySignals: [...base.returnAbuseAutomation.autoDenySignals],
    },
    abuseAlertRouting: cloneAbuseAlertRoutingConfig(base.abuseAlertRouting),
    automatedMitigations: base.automatedMitigations.map((r) => ({ ...r })),
    conditions: { ...resolveConditions(base), highAbuseCategories: [...resolveConditions(base).highAbuseCategories] },
    alwaysReviewAbove: base.alwaysReviewAbove ?? null,
    reasonAliases: { ...(base.reasonAliases ?? {}) },
    weights: { ...base.weights },
  };
  if (raw.alwaysReviewAbove !== undefined) {
    const v = raw.alwaysReviewAbove;
    if (v === null || v === '') {
      merged.alwaysReviewAbove = null;
    } else if (typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 100_000_000) {
      merged.alwaysReviewAbove = v;
    } else if (strict) {
      throw new PolicyValidationError(['"Always review above" must be an amount greater than 0, or empty to switch it off.']);
    }
  }
  if (raw.reasonAliases !== undefined) {
    const ra = sanitizeReasonAliases(raw.reasonAliases);
    if (ra.errors.length) {
      if (strict) throw new PolicyValidationError(ra.errors);
    } else {
      merged.reasonAliases = ra.value;
    }
  }
  if (raw.conditions !== undefined) {
    const mc = mergeConditions(raw.conditions, merged.conditions!);
    if (mc.errors.length) {
      if (strict) throw new PolicyValidationError(mc.errors);
    } else {
      merged.conditions = mc.value;
    }
  }

  if (typeof raw.manualReviewThreshold === 'number' && Number.isFinite(raw.manualReviewThreshold)) {
    merged.manualReviewThreshold = Math.max(1, Math.min(99, Math.round(raw.manualReviewThreshold)));
  }
  if (typeof raw.denyThreshold === 'number' && Number.isFinite(raw.denyThreshold)) {
    merged.denyThreshold = Math.max(1, Math.min(100, Math.round(raw.denyThreshold)));
  }
  if (merged.denyThreshold <= merged.manualReviewThreshold) {
    merged.denyThreshold = Math.min(100, merged.manualReviewThreshold + 1);
  }
  if (typeof raw.highValueThreshold === 'number' && Number.isFinite(raw.highValueThreshold)) {
    merged.highValueThreshold = Math.max(1, raw.highValueThreshold);
  }
  if (typeof raw.serialSwapMinPrice === 'number' && Number.isFinite(raw.serialSwapMinPrice)) {
    merged.serialSwapMinPrice = Math.max(1, raw.serialSwapMinPrice);
  }
  if (
    raw.returnAbuseAutomation &&
    typeof raw.returnAbuseAutomation === 'object' &&
    !Array.isArray(raw.returnAbuseAutomation)
  ) {
    const rawAuto = raw.returnAbuseAutomation as Record<string, unknown>;
    if (typeof rawAuto.enabled === 'boolean') {
      merged.returnAbuseAutomation.enabled = rawAuto.enabled;
    }
    if (
      typeof rawAuto.autoDenyMinAbusePoints === 'number' &&
      Number.isFinite(rawAuto.autoDenyMinAbusePoints)
    ) {
      merged.returnAbuseAutomation.autoDenyMinAbusePoints = Math.max(
        1,
        Math.min(100, Math.round(rawAuto.autoDenyMinAbusePoints))
      );
    }
    if (
      typeof rawAuto.autoDenyMinCompositeScore === 'number' &&
      Number.isFinite(rawAuto.autoDenyMinCompositeScore)
    ) {
      merged.returnAbuseAutomation.autoDenyMinCompositeScore = Math.max(
        1,
        Math.min(100, Math.round(rawAuto.autoDenyMinCompositeScore))
      );
    }
    if (typeof rawAuto.autoBlockRefundPayout === 'boolean') {
      merged.returnAbuseAutomation.autoBlockRefundPayout = rawAuto.autoBlockRefundPayout;
    }
    if (Array.isArray(rawAuto.autoDenySignals)) {
      merged.returnAbuseAutomation.autoDenySignals = rawAuto.autoDenySignals.filter(
        (s): s is RuleConfig['returnAbuseAutomation']['autoDenySignals'][number] =>
          typeof s === 'string' && ALLOWED_ABUSE_SIGNALS.has(s)
      );
    }
  }
  if (Array.isArray(raw.automatedMitigations)) {
    const sanitizedRules: AutomatedMitigationRule[] = [];
    for (const item of raw.automatedMitigations.slice(0, 50)) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const r = item as Record<string, unknown>;
      const triggerType =
        typeof r.triggerType === 'string' &&
        ALLOWED_MITIGATION_TRIGGERS.has(r.triggerType as MitigationTriggerType)
          ? (r.triggerType as MitigationTriggerType)
          : null;
      const actionType =
        typeof r.actionType === 'string' &&
        ALLOWED_MITIGATION_ACTIONS.has(r.actionType as MitigationActionType)
          ? (r.actionType as MitigationActionType)
          : null;
      if (!triggerType || !actionType) continue;

      const signal =
        typeof r.signal === 'string' && ALLOWED_SIGNAL_NAMES.has(r.signal as SignalName)
          ? (r.signal as SignalName)
          : undefined;
      const domain =
        typeof r.domain === 'string' && VALID_DOMAINS.has(r.domain as SignalDomain)
          ? (r.domain as SignalDomain)
          : undefined;
      if (triggerType === 'signal' && !signal) continue;
      if (triggerType === 'domain' && !domain) continue;

      const idRaw = typeof r.id === 'string' && r.id.trim() ? r.id.trim().slice(0, 64) : `mit_${sanitizedRules.length + 1}`;
      const nameRaw =
        typeof r.name === 'string' && r.name.trim()
          ? r.name.trim().slice(0, 100)
          : MITIGATION_ACTION_METADATA[actionType].label;
      const minRiskScore =
        typeof r.minRiskScore === 'number' && Number.isFinite(r.minRiskScore)
          ? Math.max(0, Math.min(100, Math.round(r.minRiskScore)))
          : 0;
      const maxRiskScore =
        typeof r.maxRiskScore === 'number' && Number.isFinite(r.maxRiskScore)
          ? Math.max(minRiskScore, Math.min(100, Math.round(r.maxRiskScore)))
          : undefined;

      sanitizedRules.push({
        id: idRaw,
        name: nameRaw,
        enabled: typeof r.enabled === 'boolean' ? r.enabled : true,
        triggerType,
        signal,
        domain,
        minRiskScore,
        maxRiskScore,
        actionType,
        restockingDelayDays:
          actionType === 'restocking_delay'
            ? Math.max(1, Math.min(60, Math.round(Number(r.restockingDelayDays) || 5)))
            : undefined,
        partialRefundPct:
          actionType === 'partial_refund'
            ? Math.max(1, Math.min(99, Math.round(Number(r.partialRefundPct) || 80)))
            : undefined,
        bypassManualReview: typeof r.bypassManualReview === 'boolean' ? r.bypassManualReview : true,
      });
    }
    merged.automatedMitigations = sanitizedRules;
  }
  if (
    raw.abuseAlertRouting &&
    typeof raw.abuseAlertRouting === 'object' &&
    !Array.isArray(raw.abuseAlertRouting)
  ) {
    const res = updateAbuseAlertRoutingConfig(raw.abuseAlertRouting);
    if (res.ok) {
      merged.abuseAlertRouting = res.config;
    }
  }
  if (raw.weights && typeof raw.weights === 'object' && !Array.isArray(raw.weights)) {
    const rawWeights = raw.weights as Record<string, unknown>;
    const cleanWeights = { ...merged.weights } as Record<string, number>;
    for (const key of Object.keys(DEFAULT_RULE_CONFIG.weights)) {
      const val = rawWeights[key];
      if (typeof val === 'number' && Number.isFinite(val)) {
        cleanWeights[key] = Math.max(0, Math.min(100, val));
      }
    }
    merged.weights = cleanWeights as RuleConfig['weights'];
  }
  return merged;
}

/** Trial (console) returns are saved but never counted as a shop's real activity. */
function recordRealTenantMetric(merchantId: string | undefined, decision: Decision, latencyMs: number): void {
  if (requestContext.getStore()?.isTest) return;
  recordTenantDecisionMetric(merchantId, decision, latencyMs);
}

function recordDecision(params: {
  source: string;
  endpoint: string;
  latencyMs: number;
  idempotencyKey: string | null;
  routingAction: string;
  decision: Decision;
  request: ReturnRequest;
  merchantId?: string | null;
}): DecisionLedgerRecord {
  const entry: DecisionLedgerRecord = {
    decision_id: `dec_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`,
    request_id: params.decision.request_id,
    source: params.source,
    endpoint: params.endpoint,
    scored_at: new Date().toISOString(),
    latency_ms: params.latencyMs,
    idempotency_key: params.idempotencyKey,
    routing_action: params.routingAction,
    cli: formatCliLine(params.decision),
    decision: params.decision,
    request: params.request,
    merchant_id: params.merchantId ?? null,
  };
  const isTest = Boolean(requestContext.getStore()?.isTest);
  if (isTest) {
    entry.is_test = true;
    entry.source = `test:${entry.source}`.slice(0, 80);
  }
  decisionLedger.unshift(entry);
  if (decisionLedger.length > MAX_DECISION_LEDGER) {
    decisionLedger.length = MAX_DECISION_LEDGER;
  }
  const signingSecret = getConfiguredSecret('RMS_WEBHOOK_SECRET');
  if (isTest) return entry; // trial data never sends real alerts or emails
  if (params.decision.action === 'deny') {
    triggerDenyEmailWebhooks({
      decision: params.decision,
      request: params.request,
      signingSecret,
    });
  }
  if (
    Array.isArray(params.decision.abuse_alert_routes) &&
    params.decision.abuse_alert_routes.length > 0
  ) {
    void routeAbuseAlerts({
      decision: params.decision,
      request: params.request,
      signingSecret,
    }).then((routed) => {
      if (routed.length > 0) {
        broadcastSseEvent('abuse_alert:routed', {
          alerts: routed,
          counts: getAbuseAlertRoutingState().counts,
        });
      }
    });
  }
  return entry;
}

async function startServer() {
  // Database first: everything below reads from the stores it loads.
  assertEncryptionConfigured();
  assertSessionSecretConfigured();
  assertRequiredSecrets(); // API-09: no master key or webhook secret = no start
  registerAuthPersistence();
  registerTenantPersistence();
  registerDenyAlertPersistence();
  registerAbuseAlertPersistence();
  registerSandboxPersistence();
  registerWebhookReplayPersistence();
  registerWarehousePersistence();
  registerPolicyHistoryPersistence();
  registerBillingPersistence();
  registerOutboundSettingsPersistence();
  registerImageUsagePersistence();
  if (process.env.NODE_ENV === 'production' && !getConfiguredSecret('FRAUD_AGENT_API_KEY')) {
    console.error('[security] FRAUD_AGENT_API_KEY is not set: every platform API call will be refused until it is.');
  }
  setAlertWebhookResolver(alertWebhookUrl);
  setAlertWebhookGuard(async (url) => {
    const check = validateWebhookUrl(url);
    if (!check.ok) throw new Error(check.error);
    await assertPublicHostResolution(check.url);
  });
  registerRateLimitPersistence();
  registerServerPersistence();
  await initDatabase();

  const app = express();
  const port = Number(process.env.PORT) || 3000;
  app.disable('x-powered-by');
  // TRUSTED_PROXIES: a number of proxy hops (for example 1), or a comma list of proxy addresses / ranges.
  // Empty = trust nothing, so X-Forwarded-For from callers is ignored.
  const trustedProxies = (process.env.TRUSTED_PROXIES ?? '').trim();
  if (trustedProxies) {
    app.set('trust proxy', /^\d+$/.test(trustedProxies) ? Number(trustedProxies) : trustedProxies.split(',').map((x) => x.trim()));
  }
  const isProduction = process.env.NODE_ENV === 'production';

  // AUTH-07: in production everything must use https. Plain http requests are sent to the https
  // address of APP_URL (never to a host taken from the request). Set FORCE_HTTPS=false to turn off,
  // for example when a load balancer already does the redirect and does not forward the protocol.
  const appUrl = (process.env.APP_URL ?? '').trim().replace(/\/+$/, '');
  if (isProduction && process.env.FORCE_HTTPS !== 'false') {
    if (!/^https:\/\//i.test(appUrl)) {
      log.warn('insecure_app_url', { message: 'APP_URL must start with https:// in production; http requests are NOT being redirected.' });
    } else {
      if (!trustedProxies) app.set('trust proxy', 1);
      app.use((req: Request, res: Response, next: NextFunction) => {
        if (req.secure || req.header('x-forwarded-proto') === 'https') {
          next();
          return;
        }
        // The API console calls this server itself on 127.0.0.1. That call never leaves the machine,
        // so it is not redirected (a redirect would send it out to the public address without its key).
        const remote = req.socket.remoteAddress ?? '';
        const fromThisServer = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
        if (fromThisServer && !req.header('x-forwarded-for')) {
          next();
          return;
        }
        res.redirect(308, `${appUrl}${req.originalUrl}`);
      });
    }
  }

  // Browser security headers on every response.
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY'); // nobody can embed this app in a frame (clickjacking)
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), geolocation=(), payment=(), usb=(), microphone=(self)');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups'); // Google sign-in pop-up still works
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    if (isProduction) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
      // Only our own files plus Google sign-in and Google Fonts may load or connect.
      res.setHeader(
        'Content-Security-Policy',
        [
          "default-src 'self'",
          "script-src 'self' https://accounts.google.com/gsi/",
          "style-src 'self' 'unsafe-inline' https://accounts.google.com/gsi/style https://fonts.googleapis.com",
          "font-src 'self' https://fonts.gstatic.com data:",
          "img-src 'self' data: blob: https:",
          "media-src 'self' blob:",
          "connect-src 'self' https://accounts.google.com/gsi/",
          "frame-src https://accounts.google.com/gsi/",
          "object-src 'none'",
          "base-uri 'self'",
          "form-action 'self'",
          "frame-ancestors 'none'",
        ].join('; ')
      );
    }
    if (_req.path.startsWith('/api/')) {
      res.setHeader('Cache-Control', 'no-store'); // API answers (data) are never cached
    }
    next();
  });

  // A write request is only answered after its changes are saved to PostgreSQL.
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
      next();
      return;
    }
    const originalEnd = res.end.bind(res) as (...args: unknown[]) => Response;
    let ended = false;
    res.end = ((...args: unknown[]) => {
      if (ended) return res;
      ended = true;
      void flushDatabase().finally(() => originalEnd(...args));
      return res;
    }) as typeof res.end;
    next();
  });

  // Also save changes made by read requests (for example "last used" and usage counters).
  setInterval(() => void flushDatabase(), 2000).unref();
  setInterval(() => void purgeExpired(), 10 * 60 * 1000).unref();
  // Retention rule: decisions are kept DECISION_RETENTION_DAYS days, events EVENT_RETENTION_DAYS days.
  const applyRetention = () => {
    void purgeOlderThan('decisions', 'scored_at', DECISION_RETENTION_DAYS).catch(() => undefined);
    void purgeOlderThan('return_events', 'received_at', EVENT_RETENTION_DAYS).catch(() => undefined);
  };
  applyRetention();
  setInterval(applyRetention, 6 * 60 * 60 * 1000).unref();
  const shutdown = (signal: string) => {
    log.info('shutdown', { signal });
    closeDatabase().finally(() => process.exit(0));
  };
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));

  // CODE-02: one structured log line and one metric per API call (no bodies, no keys, no query strings).
  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    const t0 = performance.now();
    res.on('finish', () => {
      const ms = Number((performance.now() - t0).toFixed(1));
      recordRequestMetric(res.statusCode, ms);
      if (req.path === '/v1/health') return;
      const level = res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info';
      log[level]('http_request', {
        method: req.method,
        path: `/api${req.path}`.replace(/[A-Za-z0-9_-]{24,}/g, ':id'),
        status: res.statusCode,
        ms,
        request_id: res.getHeader('x-request-id') ?? undefined,
      });
    });
    next();
  });

  // 1. REST API Correlation ID, CORS Allowlist, and Sliding-Window Rate Limiter
  app.use('/api/v1', (req: ApiRequest, res: Response, next: NextFunction) => {
    const incomingId = req.header('x-request-id')?.trim();
    const safeRequestId =
      incomingId && /^[a-zA-Z0-9._-]{1,64}$/.test(incomingId)
        ? incomingId
        : `req_${crypto.randomBytes(6).toString('hex')}`;
    req.apiRequestId = safeRequestId;
    res.setHeader('X-Request-Id', safeRequestId);
    res.setHeader('X-API-Version', API_VERSION);

    // Explicit Origin allowlist CORS (never wildcard '*' on authenticated APIs)
    const origin = req.header('origin');
    if (origin) {
      const allowedOrigins = getAllowedCorsOrigins(req);
      if (allowedOrigins.has(origin.replace(/\/+$/, ''))) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
        res.setHeader(
          'Access-Control-Allow-Headers',
          'Content-Type, Authorization, X-API-Key, Idempotency-Key, X-Request-Id, X-RMS-Source, X-Webhook-Signature'
        );
        res.setHeader(
          'Access-Control-Expose-Headers',
          'X-Request-Id, X-API-Version, X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset, X-RateLimit-Policy, Retry-After, X-Idempotency-Replayed'
        );
      }
    }

    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }

    // Configurable token-bucket rate limiting for external RMS integrations
    const rateIdentity = getRateIdentity(req);
    (req as ApiRequest).consoleUserId = rateIdentity.consoleUserId ?? undefined;
    const rlDecision = consumeRateLimitToken({
      clientIp: rateIdentity.bucket,
      rawRmsSource: req.header('x-rms-source'),
      path: req.path,
    });

    res.setHeader('X-RateLimit-Limit', String(rlDecision.limit));
    res.setHeader('X-RateLimit-Remaining', String(rlDecision.remaining));
    res.setHeader('X-RateLimit-Reset', String(rlDecision.resetUnix));
    res.setHeader('X-RateLimit-Policy', rlDecision.policyHeader);

    if (!rlDecision.allowed) {
      res.setHeader('Retry-After', String(rlDecision.retryAfterSeconds));
      sendApiError(
        req,
        res,
        429,
        'RATE_LIMIT_EXCEEDED',
        `Rate limit exceeded (${rlDecision.config.requests_per_window} req / ${rlDecision.config.window_seconds}s, burst ${rlDecision.config.burst_capacity}). Retry in ${rlDecision.retryAfterSeconds}s.`
      );
      return;
    }

    next();
  });

  // 2. Capture raw JSON body for optional HMAC webhook signature verification
  app.use(
    '/api/v1',
    express.json({
      limit: '2mb',
      verify: (req, _res, buf) => {
        (req as ApiRequest).rawBody = buf;
      },
    })
  );

  // 3. Clean JSON parse error handling for /api/v1
  app.use('/api/v1', (err: unknown, req: ApiRequest, res: Response, next: NextFunction) => {
    if (err && typeof err === 'object' && 'type' in err && (err as { type?: string }).type === 'entity.parse.failed') {
      sendApiError(req, res, 400, 'INVALID_JSON', 'Request body contains malformed JSON.');
      return;
    }
    if (err && typeof err === 'object' && 'status' in err && (err as { status?: number }).status === 413) {
      sendApiError(req, res, 413, 'PAYLOAD_TOO_LARGE', 'Request payload exceeds the 2 MB limit.');
      return;
    }
    next(err);
  });

  // 4. Multi-Tenant Scoped API Key + Optional Global API Key Enforcement Middleware
  app.use('/api/v1', (req: ApiRequest, res: Response, next: NextFunction) => {
    // Public discovery routes remain readable without an API key
    if (req.method === 'GET' && (req.path === '/health' || req.path === '/openapi.json')) {
      next();
      return;
    }

    // Check for per-merchant scoped API key (rfa_live_...) first so each tenant is strictly pinned & isolated
    const authHeader = req.header('authorization') || '';
    const bearerToken = authHeader.toLowerCase().startsWith('bearer ')
      ? authHeader.slice(7).trim()
      : '';
    const headerKey = (req.header('x-api-key') || '').trim();
    const candidateKey = bearerToken || headerKey;

    if (candidateKey.startsWith('rfa_live_')) {
      const tenantMatch = authenticateTenantApiKey(candidateKey);
      if (!tenantMatch) {
        res.setHeader('WWW-Authenticate', 'Bearer realm="returns-fraud-agent"');
        sendApiError(
          req,
          res,
          401,
          'UNAUTHORIZED',
          'Invalid or revoked merchant API key.'
        );
        return;
      }

      // Pin merchant identity strictly from the verified API key (never trust spoofed X-Merchant-Id)
      req.merchantId = tenantMatch.tenant.merchantId;
      req.tenantKeyId = tenantMatch.keyId;

      const callSize = returnsInCall(req);
      const planMaxBatch = getTenantMaxBatchSize(req.merchantId);
      if (callSize > planMaxBatch && planMaxBatch > 0) {
        sendApiError(
          req,
          res,
          413,
          'BATCH_TOO_LARGE_FOR_PLAN',
          `This call has ${callSize} returns; the ${tenantMatch.tenant.planTier} plan allows at most ${planMaxBatch} per call.`
        );
        return;
      }
      const quota = consumeTenantQuota(req.merchantId, callSize, monthlyReturnsInCall(req));
      res.setHeader('X-Merchant-Id', req.merchantId);
      res.setHeader('X-Tenant-Quota-Limit', String(quota.limit));
      res.setHeader('X-Tenant-Quota-Remaining', String(quota.remaining));

      if (quota.suspended) {
        sendApiError(
          req,
          res,
          403,
          'TENANT_SUSPENDED',
          `Merchant tenant "${tenantMatch.tenant.name}" is suspended and cannot process API requests.`
        );
        return;
      }
      {
        const bill = billingStatusFor(tenantMatch.tenant.merchantId);
        if (bill.blocked) {
          sendApiError(req, res, 402, 'PAYMENT_OVERDUE', paymentBlockMessage(tenantMatch.tenant.name, bill.paidUntil));
          return;
        }
      }
      if (quota.monthlyLimitReached) {
        res.setHeader('Retry-After', String(quota.retryAfterSeconds));
        sendApiError(
          req,
          res,
          429,
          'MONTHLY_PLAN_LIMIT',
          `This shop has used all ${quota.monthlyLimit} returns in its plan this month. Ask the administrator to upgrade the plan, or wait until next month.`
        );
        return;
      }
      if (!quota.allowed) {
        res.setHeader('Retry-After', String(quota.retryAfterSeconds));
        sendApiError(
          req,
          res,
          429,
          'TENANT_RATE_LIMITED',
          `Merchant "${tenantMatch.tenant.name}" exceeded its isolated quota (${tenantMatch.tenant.quota.requestsPerMinute} req/min). Retry in ${quota.retryAfterSeconds}s.`
        );
        return;
      }

      next();
      return;
    }

    // Webhook & unified event endpoints allow HMAC signature verification when RMS_WEBHOOK_SECRET is configured,
    // otherwise fall back to API key verification when FRAUD_AGENT_API_KEY is set.
    if (
      (req.path === '/webhooks/rms' || req.path === '/events') &&
      getConfiguredSecret('RMS_WEBHOOK_SECRET') &&
      req.header('x-webhook-signature')
    ) {
      // The console signs the events it sends too; a signed-in operator sent with it is still
      // recognised, so console test returns (Simulate Incoming) get the same treatment as other console calls.
      const signedOperatorToken = (req.header('x-operator-token') || '').trim();
      const signedOperator = signedOperatorToken ? authenticateBearerToken(signedOperatorToken) : null;
      req.operatorVerified = Boolean(signedOperator);
      req.operatorAdmin = Boolean(signedOperator && isPlatformAdminActor(signedOperator));
      req.operatorId = signedOperator?.userId;
      req.isTestData = Boolean(signedOperator) && req.header('x-test-data') === 'true';
      const signedLimit = signedOperator ? shopLimitOf(signedOperator) : null;
      if (signedLimit !== null) {
        if (!getMerchantTenantById(signedLimit)) {
          sendApiError(req, res, 403, 'NO_SHOP', 'No shop is assigned to your account.');
          return;
        }
        req.merchantId = signedLimit;
      }
      next();
      return;
    }
    if (!verifyApiKey(req)) {
      res.setHeader('WWW-Authenticate', 'Bearer realm="returns-fraud-agent"');
      sendApiError(
        req,
        res,
        401,
        'UNAUTHORIZED',
        'Valid API key required via Authorization: Bearer <key> or X-API-Key header.'
      );
      return;
    }

    // API-03: a limit for this key on its own, whatever addresses it is used from.
    {
      const perKey = Number(process.env.API_KEY_RATE_PER_MINUTE ?? 600);
      // Console calls are counted per signed-in person, not against the shared master key.
      const budgetId = req.consoleUserId
        ? `console:${req.consoleUserId}`
        : `platform:${crypto.createHash('sha256').update(candidateKey).digest('hex').slice(0, 12)}`;
      const budget = consumeKeyBudget(budgetId, Number.isFinite(perKey) && perKey > 0 ? perKey : 600);
      if (!budget.allowed) {
        res.setHeader('Retry-After', String(budget.retryAfterSeconds));
        sendApiError(req, res, 429, 'KEY_RATE_LIMITED', `This API key exceeded its limit. Retry in ${budget.retryAfterSeconds}s.`);
        return;
      }
    }

    // Optional explicit X-Merchant-Id scoping for global/operator callers
    const headerMerchant = (req.header('x-merchant-id') || '').trim().toLowerCase();
    if (headerMerchant && MERCHANT_ID_REGEX.test(headerMerchant)) {
      const foundTenant = getMerchantTenantById(headerMerchant);
      if (!foundTenant) {
        sendApiError(
          req,
          res,
          404,
          'TENANT_NOT_FOUND',
          `Unknown merchant tenant "${headerMerchant}".`
        );
        return;
      }
      req.merchantId = foundTenant.merchantId;
      const callSize = returnsInCall(req);
      const planMaxBatch = getTenantMaxBatchSize(req.merchantId);
      if (callSize > planMaxBatch && planMaxBatch > 0) {
        sendApiError(req, res, 413, 'BATCH_TOO_LARGE_FOR_PLAN', `This call has ${callSize} returns; the ${foundTenant.planTier} plan allows at most ${planMaxBatch} per call.`);
        return;
      }
      const quota = consumeTenantQuota(req.merchantId, callSize, monthlyReturnsInCall(req));
      res.setHeader('X-Merchant-Id', req.merchantId);
      res.setHeader('X-Tenant-Quota-Limit', String(quota.limit));
      res.setHeader('X-Tenant-Quota-Remaining', String(quota.remaining));
      if (quota.suspended) {
        sendApiError(
          req,
          res,
          403,
          'TENANT_SUSPENDED',
          `Merchant tenant "${foundTenant.name}" is suspended and cannot process API requests.`
        );
        return;
      }
      {
        const bill = billingStatusFor(foundTenant.merchantId);
        if (bill.blocked) {
          sendApiError(req, res, 402, 'PAYMENT_OVERDUE', paymentBlockMessage(foundTenant.name, bill.paidUntil));
          return;
        }
      }
      if (quota.monthlyLimitReached) {
        res.setHeader('Retry-After', String(quota.retryAfterSeconds));
        sendApiError(
          req,
          res,
          429,
          'MONTHLY_PLAN_LIMIT',
          `This shop has used all ${quota.monthlyLimit} returns in its plan this month. Ask the administrator to upgrade the plan, or wait until next month.`
        );
        return;
      }
      if (!quota.allowed) {
        res.setHeader('Retry-After', String(quota.retryAfterSeconds));
        sendApiError(
          req,
          res,
          429,
          'TENANT_RATE_LIMITED',
          `Merchant "${foundTenant.name}" exceeded its isolated quota (${foundTenant.quota.requestsPerMinute} req/min). Retry in ${quota.retryAfterSeconds}s.`
        );
        return;
      }
    }

    // 5. Enforce Sandbox Rules & MFA bypass check for /api/v1/*
    const productionKeyConfigured = Boolean(getConfiguredSecret('FRAUD_AGENT_API_KEY'));
    const operatorTokenHeader =
      extractBearerToken(req.header('x-operator-token') || undefined) ||
      (req.header('x-operator-token') || '').trim() ||
      (candidateKey && !candidateKey.startsWith('rfa_live_') ? candidateKey : null);
    const verifiedOperator = operatorTokenHeader
      ? authenticateBearerToken(operatorTokenHeader)
      : null;
    const isMfaVerifiedOperator = Boolean(
      verifiedOperator && isPlatformAdminActor(verifiedOperator)
    );

    req.operatorVerified = Boolean(verifiedOperator);
    req.operatorAdmin = isMfaVerifiedOperator;
    req.operatorId = verifiedOperator?.userId;
    // Only a signed-in operator can mark a call as trial data (the console does this for explorer calls).
    req.isTestData = Boolean(verifiedOperator) && req.header('x-test-data') === 'true';
    res.setHeader('X-Sandbox-Enforced', 'true');
    res.setHeader(
      'X-Sandbox-Mode',
      productionKeyConfigured ? 'production_key' : 'restricted_sandbox'
    );

    const sandboxEval = evaluateSandboxRequest({
      method: req.method,
      path: req.path,
      body: req.body,
      isProductionApiKey: productionKeyConfigured && verifyApiKey(req),
      isMfaVerifiedOperator,
      envHeader: req.header('x-environment'),
      apiKeyHeader: candidateKey,
      actorLabel: verifiedOperator?.userId ?? req.merchantId ?? 'sandbox_caller',
    });
    if (!sandboxEval.allowed) {
      recordRbacAudit({
        actorUid: verifiedOperator?.uid ?? 'sandbox',
        actorUserId: verifiedOperator?.userId ?? req.merchantId ?? 'sandbox_caller',
        actorRole: verifiedOperator?.role ?? 'merchant_user',
        action: 'sandbox_rule_blocked',
        targetId: `${req.method} /api/v1${req.path}`,
        summary: sandboxEval.error ?? 'Blocked by enforced Sandbox Rules',
      });
      sendApiError(
        req,
        res,
        sandboxEval.status ?? 403,
        sandboxEval.code ?? 'SANDBOX_RULE_VIOLATION',
        sandboxEval.error ?? 'Blocked by enforced Sandbox Rules.'
      );
      return;
    }

    next();
  });

  // =========================================================================
  // ROLE-BASED ACCESS CONTROL (RBAC) AUTH ROUTES (/api/auth/*)
  // User ID + Password accounts hashed with scrypt, HMAC-SHA256 Bearer tokens
  // =========================================================================
  app.use('/api/auth', express.json({ limit: '64kb' }));

  app.use('/api/auth', (req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'no-store');
    const normalizeHost = (value: string): string =>
      value.trim().toLowerCase().replace(/:(443|80)$/, '');
    const candidateHosts = new Set<string>();
    const forwardedHost = req.header('x-forwarded-host');
    if (forwardedHost) {
      for (const part of forwardedHost.split(',')) {
        const clean = normalizeHost(part);
        if (clean) candidateHosts.add(clean);
      }
    }
    const rawHost = req.header('host');
    if (rawHost) {
      const clean = normalizeHost(rawHost);
      if (clean) candidateHosts.add(clean);
    }

    const origin = req.header('origin');
    const secFetchSite = req.header('sec-fetch-site');

    if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
      res.status(403).json({ ok: false, error: 'Cross-origin authentication access is forbidden.' });
      return;
    }
    if (origin && candidateHosts.size > 0) {
      try {
        const originHost = normalizeHost(new URL(origin).host);
        if (!candidateHosts.has(originHost)) {
          res.status(403).json({ ok: false, error: 'Origin mismatch on authentication route.' });
          return;
        }
      } catch {
        res.status(403).json({ ok: false, error: 'Invalid Origin header.' });
        return;
      }
    }
    if (req.method !== 'GET' && req.header('x-requested-with') !== 'ReturnsFraudConsole') {
      res.status(403).json({ ok: false, error: 'Missing required X-Requested-With header.' });
      return;
    }
    next();
  });

  app.post('/api/auth/challenge', (req: Request, res: Response) => {
    const body = req.body as { action?: unknown; userId?: unknown };
    const userId = typeof body?.userId === 'string' ? body.userId : '';
    const clientIp = req.ip || 'unknown';
    // Counted per address only: changing the User ID must not give a fresh allowance.
    const rl = checkAuthRateLimit(`challenge:${clientIp}`);
    if (!rl.allowed) {
      res.setHeader('Retry-After', String(rl.retryAfterSeconds));
      res.status(429).json({
        ok: false,
        error: `Too many verification requests. Retry in ${rl.retryAfterSeconds}s.`,
      });
      return;
    }

    const result = issueVerificationChallenge({
      action: body?.action,
      userId,
    });
    if (!result.ok) {
      res.status(result.status).json({ ok: false, error: result.error });
      return;
    }
    res.json({
      ok: true,
      challenge_token: result.challengeToken,
      expires_at: result.expiresAt,
      action: result.action,
      user_id: result.userId,
    });
  });

  // =========================================================================
  // QR CODE FRONTEND AUTHENTICATION (/api/auth/qr/*)
  // =========================================================================
  app.post('/api/auth/qr/session', (req: Request, res: Response) => {
    const clientIp = getClientIp(req);
    const rl = checkAuthRateLimit(`qr_create:${clientIp}`);
    if (!rl.allowed) {
      res.setHeader('Retry-After', String(rl.retryAfterSeconds));
      res.status(429).json({
        ok: false,
        error: `Too many QR sign-in sessions requested. Retry in ${rl.retryAfterSeconds}s.`,
      });
      return;
    }

    const created = createQrAuthSession({ requesterIp: clientIp });
    res.status(201).json({
      ok: true,
      session_id: created.sessionId,
      poll_secret: created.pollSecret,
      confirm_code: created.confirmCode,
      expires_at: created.expiresAt,
      ttl_seconds: created.ttlSeconds,
    });
  });

  app.get('/api/auth/qr/session/:id', (req: Request, res: Response) => {
    const sessionId = String(req.params.id ?? '');
    const pollSecret = (req.header('x-qr-poll-secret') || '').trim();
    const result = pollQrAuthSession({ sessionId, pollSecret });
    if (!result.ok) {
      res.status(result.status).json({ ok: false, error: result.error });
      return;
    }

    if (result.status === 'approved') {
      res.json({
        ok: true,
        status: 'approved',
        token: result.token,
        expires_at: result.expiresAt,
        user: result.user,
        mfa_required: result.mfaRequired,
        mfa_verified: result.mfaVerified,
        backend_verified: result.user.backendVerified === true,
      });
      return;
    }

    res.json({
      ok: true,
      status: result.status,
      ...(result.status === 'pending' ? { expires_at: result.expiresAt } : {}),
    });
  });

  app.post('/api/auth/qr/approve', (req: Request, res: Response) => {
    const token = extractBearerToken(req.header('authorization'));
    const actor = authenticateBearerToken(token);
    if (!actor) {
      res.status(401).json({
        ok: false,
        error: 'Verified, MFA-authenticated session required to approve QR sign-in.',
      });
      return;
    }

    const rl = checkAuthRateLimit(`qr_approve:${actor.userId}`);
    if (!rl.allowed) {
      res.setHeader('Retry-After', String(rl.retryAfterSeconds));
      res.status(429).json({
        ok: false,
        error: `Too many QR approval attempts. Retry in ${rl.retryAfterSeconds}s.`,
      });
      return;
    }

    const body = req.body as { sessionId?: unknown; confirmCode?: unknown };
    const sessionId = typeof body?.sessionId === 'string' ? body.sessionId.trim() : '';
    const confirmCode = typeof body?.confirmCode === 'string' ? body.confirmCode.trim() : '';

    // The session ID from the scanned QR link is required; a typed 6-character code alone is not enough.
    const result = approveQrAuthSession({ actor, sessionId, confirmCode });
    if (!result.ok) {
      res.status(result.status).json({ ok: false, error: result.error });
      return;
    }
    res.json({ ok: true, session_id: result.sessionId, approved_by: result.approvedBy });
  });

  app.post('/api/auth/qr/reject', (req: Request, res: Response) => {
    const token = extractBearerToken(req.header('authorization'));
    const actor = authenticateBearerToken(token);
    if (!actor) {
      res.status(401).json({ ok: false, error: 'Authentication required.' });
      return;
    }
    const body = req.body as { sessionId?: unknown };
    const result = rejectQrAuthSession({
      actor,
      sessionId: typeof body?.sessionId === 'string' ? body.sessionId : '',
    });
    if (!result.ok) {
      res.status(result.status).json({ ok: false, error: result.error });
      return;
    }
    res.json({ ok: true, session_id: result.sessionId });
  });

  // New accounts per address per hour (self sign-up only).
  const SIGNUP_WINDOW_MS = 60 * 60_000;
  const signupsByIp = new Map<string, number[]>();
  const signupLimit = () => {
    const n = Number(process.env.SIGNUP_PER_HOUR_PER_IP);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 5;
  };
  const signupWaitSeconds = (ip: string): number => {
    const now = Date.now();
    const recent = (signupsByIp.get(ip) ?? []).filter((t) => now - t < SIGNUP_WINDOW_MS);
    signupsByIp.set(ip, recent);
    if (recent.length < signupLimit()) return 0;
    return Math.max(1, Math.ceil((SIGNUP_WINDOW_MS - (now - recent[0])) / 1000));
  };
  const recordSignup = (ip: string) => {
    const list = signupsByIp.get(ip) ?? [];
    list.push(Date.now());
    signupsByIp.set(ip, list);
    if (signupsByIp.size > 5000) {
      const oldest = signupsByIp.keys().next().value;
      if (oldest) signupsByIp.delete(oldest);
    }
  };
  // Sign-ups nobody approved within 7 days are removed (checked at start-up and every hour).
  const purgePending = () => {
    try {
      const n = purgeStalePendingAccounts();
      if (n > 0) log.info('pending_accounts_removed', { count: n });
    } catch (err) {
      log.warn('pending_accounts_purge_failed', { error: err instanceof Error ? err.message : String(err) });
    }
  };
  purgePending();
  setInterval(purgePending, 60 * 60_000).unref();

  app.post('/api/auth/register', async (req: Request, res: Response) => {
    const body = req.body as {
      userId?: unknown;
      displayName?: unknown;
      role?: unknown;
      storeId?: unknown;
      password?: unknown;
      email?: unknown;
      requestedScopes?: unknown;
      verificationChallenge?: unknown;
    };
    const userId = typeof body?.userId === 'string' ? body.userId : '';
    const clientIp = req.ip || 'unknown';
    const rl = checkAuthRateLimit(`register:${clientIp}`);
    if (!rl.allowed) {
      res.setHeader('Retry-After', String(rl.retryAfterSeconds));
      res.status(429).json({
        ok: false,
        error: `Too many account creation attempts. Retry in ${rl.retryAfterSeconds}s.`,
      });
      return;
    }

    const actorToken = extractBearerToken(req.header('authorization'));
    const actor = authenticateBearerToken(actorToken);
    // Self sign-ups: at most a few new accounts an hour from one address (accounts the administrator creates are not counted).
    const selfSignup = !actor;
    if (selfSignup) {
      const wait = signupWaitSeconds(clientIp);
      if (wait > 0) {
        res.setHeader('Retry-After', String(wait));
        res.status(429).json({ ok: false, error: `Too many new accounts from this address. Try again in ${Math.ceil(wait / 60)} minutes.` });
        return;
      }
    }
    const password = typeof body?.password === 'string' ? body.password : '';
    const email = typeof body?.email === 'string' ? body.email : '';
    const passwordError = await checkNewPassword(password, { userId, email });
    if (passwordError) {
      res.status(400).json({ ok: false, error: passwordError, verification_required: false });
      return;
    }

    const result = registerAccount({
      userId,
      displayName: typeof body?.displayName === 'string' ? body.displayName : '',
      role: body?.role,
      storeId: typeof body?.storeId === 'string' ? body.storeId : '',
      password,
      email,
      requestedScopes: body?.requestedScopes,
      verificationChallenge: body?.verificationChallenge,
      actor,
    });
    if (!result.ok) {
      res.status(result.status).json({
        ok: false,
        error: result.error,
        verification_required: Boolean(result.verificationRequired),
      });
      return;
    }
    if (selfSignup) recordSignup(clientIp);
    res.status(201).json({
      ok: true,
      token: result.token,
      expires_at: result.expiresAt,
      user: result.user,
      scopes: result.user.scopes,
      permissions: ROLE_DEFINITIONS[result.user.role].permissions,
      verification_required: result.verificationRequired,
      backend_verified: result.user.backendVerified === true,
      mfa_required: result.mfaRequired,
      mfa_verified: false,
      account_status: result.user.verificationStatus ?? null,
    });
  });

  app.post('/api/auth/email/confirm', (req: Request, res: Response) => {
    const rl = checkAuthRateLimit(`email_confirm:${req.ip || 'unknown'}`);
    if (!rl.allowed) {
      res.status(429).json({ ok: false, error: 'Too many attempts. Try again shortly.' });
      return;
    }
    if (!confirmAccountEmail((req.body as { token?: unknown })?.token)) {
      res.status(400).json({ ok: false, error: 'This confirmation link is not valid.' });
      return;
    }
    res.json({ ok: true });
  });

  app.post('/api/auth/login', (req: Request, res: Response) => {
    const body = req.body as {
      userId?: unknown;
      password?: unknown;
      verificationChallenge?: unknown;
      mfaCode?: unknown;
    };
    const userId = typeof body?.userId === 'string' ? body.userId : '';
    const clientIp = req.ip || 'unknown';
    const rl = checkAuthRateLimit(`login:${clientIp}:${userId}`);
    if (!rl.allowed) {
      res.setHeader('Retry-After', String(rl.retryAfterSeconds));
      res.status(429).json({
        ok: false,
        error: `Too many sign-in attempts. Retry in ${rl.retryAfterSeconds}s.`,
      });
      return;
    }

    const result = loginAccount({
      userId,
      password: typeof body?.password === 'string' ? body.password : '',
      verificationChallenge: body?.verificationChallenge,
      mfaCode: body?.mfaCode,
      clientIp,
    });
    if (!result.ok) {
      res.status(result.status).json({
        ok: false,
        error: result.error,
        verification_required: Boolean(result.verificationRequired),
        account_status: result.accountStatus ?? null,
        submitted_at: result.submittedAt ?? null,
        verification_email: result.verificationEmail ?? null,
        password_change_required: result.passwordChangeRequired === true,
        reset_token: result.resetToken ?? null,
      });
      return;
    }
    res.json({
      ok: true,
      token: result.token,
      expires_at: result.expiresAt,
      user: result.user,
      permissions: ROLE_DEFINITIONS[result.user.role].permissions,
      backend_verified: true,
      mfa_required: result.mfaRequired,
      mfa_verified: result.mfaVerified,
    });
  });

  // ---- Forgot password / reset (one-time email link) ------------------------------------
  // Passwords are reset only by the platform administrator or the user's shop owner (Store Manager with
  // "Manage team"), who send the user a one-time link. There is no self-service email reset.
  app.post('/api/auth/password/forgot', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      self_service: false,
      message:
        "Passwords are reset by your shop owner or the platform administrator. Ask them to send you a one-time reset link.",
    });
  });

  app.post('/api/auth/password/reset/check', (req: Request, res: Response) => {
    const clientIp = req.ip || 'unknown';
    const rl = checkAuthRateLimit(`reset_check:${clientIp}`);
    if (!rl.allowed) {
      res.status(429).json({ ok: false, error: 'Too many attempts. Try again shortly.' });
      return;
    }
    const check = checkPasswordResetToken((req.body as { token?: unknown })?.token);
    res.json(check.ok ? { ok: true, purpose: check.purpose } : { ok: false });
  });

  app.post('/api/auth/password/reset', async (req: Request, res: Response) => {
    const clientIp = req.ip || 'unknown';
    const rl = checkAuthRateLimit(`reset:${clientIp}`);
    if (!rl.allowed) {
      res.setHeader('Retry-After', String(rl.retryAfterSeconds));
      res.status(429).json({ ok: false, error: `Too many attempts. Retry in ${rl.retryAfterSeconds}s.` });
      return;
    }
    const body = req.body as { token?: unknown; password?: unknown };
    const password = typeof body?.password === 'string' ? body.password : '';
    const preview = checkPasswordResetToken(body?.token);
    if (!preview.ok) {
      res.status(400).json({ ok: false, error: 'This reset link is not valid or has expired.' });
      return;
    }
    const breachError = await checkNewPassword(password, { userId: preview.userId });
    if (breachError) {
      res.status(400).json({ ok: false, error: breachError });
      return;
    }
    const result = completePasswordReset({ token: body?.token, newPassword: password });
    if (!result.ok) {
      res.status(result.status).json({ ok: false, error: result.error });
      return;
    }
    res.json({ ok: true, message: 'Your password was changed. Sign in with the new password.' });
  });

  // Administrator starts a reset for someone else.
  // The administrator's address comes from ADMIN_EMAIL only; the sign-in screen asks the server for it.
  app.get('/api/auth/public-config', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    // adminEmails: everyone on the ADMIN_EMAIL list, so "Contact Administrator" reaches all of them.
    res.json({ ok: true, adminEmail: VERIFICATION_ADMIN_EMAIL, adminEmails: ADMIN_EMAILS });
  });

  app.post('/api/auth/users/:userId/sign-out', (req: Request, res: Response) => {
    const actor = authenticateBearerToken(extractBearerToken(req.header('authorization')));
    if (!actor) {
      res.status(401).json({ ok: false, error: 'Authentication required.' });
      return;
    }
    const result = adminSignOutUser({ actor, targetUserId: req.params.userId ?? '' });
    if (!result.ok) {
      res.status(result.status).json({ ok: false, error: result.error });
      return;
    }
    res.json({ ok: true, userId: result.userId });
  });

  app.post('/api/auth/users/:userId/password-reset', async (req: Request, res: Response) => {
    const actor = authenticateBearerToken(extractBearerToken(req.header('authorization')));
    if (!actor) {
      res.status(401).json({ ok: false, error: 'Authentication required.' });
      return;
    }
    const result = await adminCreatePasswordReset({ actor, targetUserId: req.params.userId ?? '' });
    if (!result.ok) {
      res.status(result.status).json({ ok: false, error: result.error });
      return;
    }
    res.json({
      ok: true,
      emailed: result.emailed,
      link: result.link,
      expires_in_minutes: result.expiresInMinutes,
    });
  });

  // ---- Invitations (the only way to add staff) --------------------------------------------
  app.get('/api/auth/invitations', (req: Request, res: Response) => {
    const actor = authenticateBearerToken(extractBearerToken(req.header('authorization')));
    if (!actor) {
      res.status(401).json({ ok: false, error: 'Authentication required.' });
      return;
    }
    res.json({ ok: true, invitations: listInvitations(actor), mail_configured: isMailConfigured() });
  });

  app.post('/api/auth/invitations', async (req: Request, res: Response) => {
    const actor = authenticateBearerToken(extractBearerToken(req.header('authorization')));
    if (!actor) {
      res.status(401).json({ ok: false, error: 'Authentication required.' });
      return;
    }
    const body = req.body as { email?: unknown; userId?: unknown; role?: unknown; storeId?: unknown; displayName?: unknown };
    const result = await createInvitation({
      actor,
      email: body?.email,
      userId: body?.userId,
      role: body?.role,
      storeId: body?.storeId,
      displayName: body?.displayName,
    });
    if (!result.ok) {
      res.status(result.status).json({ ok: false, error: result.error });
      return;
    }
    res.status(201).json({
      ok: true,
      invitation: result.invitation,
      emailed: result.emailed,
      link: result.link,
    });
  });

  app.delete('/api/auth/invitations/:id', (req: Request, res: Response) => {
    const actor = authenticateBearerToken(extractBearerToken(req.header('authorization')));
    if (!actor) {
      res.status(401).json({ ok: false, error: 'Authentication required.' });
      return;
    }
    const result = revokeInvitation({ actor, invitationId: req.params.id ?? '' });
    if (!result.ok) {
      res.status(result.status).json({ ok: false, error: result.error });
      return;
    }
    res.json({ ok: true });
  });

  app.post('/api/auth/invitations/preview', (req: Request, res: Response) => {
    const clientIp = req.ip || 'unknown';
    const rl = checkAuthRateLimit(`invite_preview:${clientIp}`);
    if (!rl.allowed) {
      res.status(429).json({ ok: false, error: 'Too many attempts. Try again shortly.' });
      return;
    }
    const preview = previewInvitation((req.body as { token?: unknown })?.token);
    res.json(
      preview.ok
        ? { ok: true, email: preview.email, userId: preview.userId, role: preview.role, displayName: preview.displayName }
        : { ok: false }
    );
  });

  app.post('/api/auth/invitations/accept', async (req: Request, res: Response) => {
    const clientIp = req.ip || 'unknown';
    const rl = checkAuthRateLimit(`invite_accept:${clientIp}`);
    if (!rl.allowed) {
      res.setHeader('Retry-After', String(rl.retryAfterSeconds));
      res.status(429).json({ ok: false, error: `Too many attempts. Retry in ${rl.retryAfterSeconds}s.` });
      return;
    }
    const body = req.body as {
      token?: unknown;
      userId?: unknown;
      displayName?: unknown;
      password?: unknown;
      verificationChallenge?: unknown;
    };
    const password = typeof body?.password === 'string' ? body.password : '';
    const preview = previewInvitation(body?.token);
    if (preview.ok) {
      const breachError = await checkNewPassword(password, {
        userId: typeof body?.userId === 'string' ? body.userId : '',
        email: preview.email,
      });
      if (breachError) {
        res.status(400).json({ ok: false, error: breachError });
        return;
      }
    }
    const result = acceptInvitation({
      token: body?.token,
      userId: typeof body?.userId === 'string' ? body.userId : '',
      displayName: typeof body?.displayName === 'string' ? body.displayName : '',
      password,
      verificationChallenge: body?.verificationChallenge,
      clientIp,
    });
    if (!result.ok) {
      res.status(result.status).json({ ok: false, error: result.error });
      return;
    }
    res.status(201).json({
      ok: true,
      token: result.token,
      expires_at: result.expiresAt,
      user: result.user,
      permissions: ROLE_DEFINITIONS[result.user.role].permissions,
      backend_verified: true,
      mfa_required: result.mfaRequired,
      mfa_verified: false,
    });
  });

  // What the administrator should look at: people waiting for approval, and suspicious sign-in activity.
  app.get('/api/auth/alerts', (req: Request, res: Response) => {
    const actor = authenticateBearerToken(extractBearerToken(req.header('authorization')));
    if (!actor) {
      res.status(401).json({ ok: false, error: 'Authentication required.' });
      return;
    }
    const alerts = listAdminAlerts(actor);
    // One list for the bell's dropdown, newest first, each with a read flag.
    const items = [
      ...alerts.pendingAccounts.map((a) => {
        const id = adminAlertId('pending', `${a.userId}:${a.createdAt}`);
        return {
          id,
          kind: 'pending_account' as const,
          title: 'Account waiting for approval',
          detail: `${a.displayName || a.userId}${a.email ? ` (${a.email})` : ''}`,
          created_at: a.createdAt,
          read: isAdminAlertRead(id),
        };
      }),
      ...alerts.securityEvents.map((e) => {
        const id = adminAlertId('event', e.eventId);
        return {
          id,
          kind: 'security_event' as const,
          title: ADMIN_ALERT_TITLES[e.action] ?? 'Security event',
          detail: e.summary,
          created_at: e.createdAt,
          read: isAdminAlertRead(id),
        };
      }),
      ...(isPlatformAdminActor(actor) ? billingAlertItems() : []).map((b) => ({ ...b, read: isAdminAlertRead(b.id) })),
    ].sort((a, b) => b.created_at.localeCompare(a.created_at));
    res.json({
      ok: true,
      pending_accounts: alerts.pendingAccounts,
      security_events: alerts.securityEvents,
      items,
      count: items.length,
      unread_count: items.filter((i) => !i.read).length,
    });
  });

  app.post('/api/auth/alerts/read', (req: Request, res: Response) => {
    const actor = authenticateBearerToken(extractBearerToken(req.header('authorization')));
    if (!actor) {
      res.status(401).json({ ok: false, error: 'Authentication required.' });
      return;
    }
    const body = req.body as { ids?: unknown; all?: unknown };
    let ids: string[] = [];
    if (body?.all === true) {
      const alerts = listAdminAlerts(actor);
      ids = [
        ...alerts.pendingAccounts.map((a) => adminAlertId('pending', `${a.userId}:${a.createdAt}`)),
        ...alerts.securityEvents.map((e) => adminAlertId('event', e.eventId)),
        ...(isPlatformAdminActor(actor) ? billingAlertItems().map((b) => b.id) : []),
      ];
    } else if (Array.isArray(body?.ids)) {
      ids = body.ids.filter((x): x is string => typeof x === 'string');
    } else {
      res.status(400).json({ ok: false, error: 'Send ids (a list) or all: true.' });
      return;
    }
    if (!markAdminAlertsRead(actor, ids)) {
      res.status(403).json({ ok: false, error: 'Only the administrator can do this.' });
      return;
    }
    res.json({ ok: true });
  });

  app.post('/api/auth/verify-google', async (req: Request, res: Response) => {
    const clientIp = req.ip || 'unknown';
    const rl = checkAuthRateLimit(`verify_google:${clientIp}`);
    if (!rl.allowed) {
      res.setHeader('Retry-After', String(rl.retryAfterSeconds));
      res.status(429).json({
        ok: false,
        error: `Too many Google verification attempts. Retry in ${rl.retryAfterSeconds}s.`,
      });
      return;
    }

    const body = req.body as { idToken?: unknown };
    const headerToken = extractBearerToken(req.header('authorization'));
    const idToken =
      typeof body?.idToken === 'string' && body.idToken.trim()
        ? body.idToken.trim()
        : headerToken ?? '';

    const result = await verifyGoogleIdTokenAndIssueSession({ idToken });
    if (!result.ok) {
      res.status(result.status).json({
        ok: false,
        error: result.error,
        backend_verified: false,
        verification_required: Boolean(result.verificationRequired),
      });
      return;
    }
    res.json({
      ok: true,
      token: result.token,
      expires_at: result.expiresAt,
      user: result.user,
      permissions: ROLE_DEFINITIONS[result.user.role].permissions,
      backend_verified: true,
      mfa_required: result.mfaRequired,
      mfa_verified: result.mfaVerified,
    });
  });

  // =========================================================================
  // MULTI-FACTOR AUTHENTICATION (RFC 6238 TOTP MFA) ROUTES
  // =========================================================================
  app.post('/api/auth/mfa/enroll', (req: Request, res: Response) => {
    const token = extractBearerToken(req.header('authorization'));
    const actor = authenticateBearerToken(token, { allowPendingMfa: true });
    if (!actor) {
      res.status(401).json({ ok: false, error: 'Authentication required to enroll MFA.' });
      return;
    }
    const rl = checkAuthRateLimit(`mfa_enroll:${req.ip || 'unknown'}:${actor.userId}`);
    if (!rl.allowed) {
      res.setHeader('Retry-After', String(rl.retryAfterSeconds));
      res.status(429).json({
        ok: false,
        error: `Too many MFA enrollment attempts. Retry in ${rl.retryAfterSeconds}s.`,
      });
      return;
    }
    const result = initiateMfaEnrollment(actor);
    if (!result.ok) {
      res.status(result.status).json({ ok: false, error: result.error });
      return;
    }
    res.json({
      ok: true,
      secret: result.secret,
      otpauth_uri: result.otpauthUri,
      issuer: result.issuer,
      account_name: result.accountName,
      period: result.period,
      digits: result.digits,
    });
  });

  app.post('/api/auth/mfa/confirm', (req: Request, res: Response) => {
    const token = extractBearerToken(req.header('authorization'));
    const actor = authenticateBearerToken(token, { allowPendingMfa: true });
    if (!actor) {
      res.status(401).json({ ok: false, error: 'Authentication required to confirm MFA.' });
      return;
    }
    const rl = checkAuthRateLimit(`mfa_confirm:${req.ip || 'unknown'}:${actor.userId}`);
    if (!rl.allowed) {
      res.setHeader('Retry-After', String(rl.retryAfterSeconds));
      res.status(429).json({
        ok: false,
        error: `Too many MFA confirmation attempts. Retry in ${rl.retryAfterSeconds}s.`,
      });
      return;
    }
    const body = req.body as { code?: unknown };
    const result = confirmMfaEnrollment({
      actor,
      code: typeof body?.code === 'string' ? body.code : '',
    });
    if (!result.ok) {
      res.status(result.status).json({ ok: false, error: result.error });
      return;
    }
    revokeBearerToken(token);
    res.json({
      ok: true,
      token: result.token,
      expires_at: result.expiresAt,
      user: result.user,
      recovery_codes: result.recoveryCodes,
      mfa_verified: true,
    });
  });

  app.post('/api/auth/mfa/verify', (req: Request, res: Response) => {
    const token = extractBearerToken(req.header('authorization'));
    const actor = authenticateBearerToken(token, { allowPendingMfa: true });
    if (!actor) {
      res.status(401).json({ ok: false, error: 'Authentication required to verify MFA.' });
      return;
    }
    const rl = checkAuthRateLimit(`mfa_verify:${req.ip || 'unknown'}:${actor.userId}`);
    if (!rl.allowed) {
      res.setHeader('Retry-After', String(rl.retryAfterSeconds));
      res.status(429).json({
        ok: false,
        error: `Too many MFA verification attempts. Retry in ${rl.retryAfterSeconds}s.`,
      });
      return;
    }
    const body = req.body as { code?: unknown };
    const result = verifyMfaChallenge({
      actor,
      code: typeof body?.code === 'string' ? body.code : '',
    });
    if (!result.ok) {
      res.status(result.status).json({ ok: false, error: result.error });
      return;
    }
    revokeBearerToken(token);
    res.json({
      ok: true,
      token: result.token,
      expires_at: result.expiresAt,
      user: result.user,
      used_recovery_code: result.usedRecoveryCode,
      mfa_verified: true,
    });
  });

  app.get('/api/auth/verification-status', (req: Request, res: Response) => {
    const token = extractBearerToken(req.header('authorization'));
    const actor = authenticateBearerToken(token);
    if (!actor) {
      res.status(401).json({ ok: false, error: 'MFA-verified authentication required.' });
      return;
    }
    res.json({
      ok: true,
      mail_configured: isMailConfigured(),
      mfa_enforced: true,
      sandbox_rules: getSandboxRulesSummary(),
    });
  });

  app.post('/api/auth/logout', (req: Request, res: Response) => {
    const token = extractBearerToken(req.header('authorization'));
    revokeBearerToken(token);
    res.json({ ok: true });
  });

  app.get('/api/auth/me', (req: Request, res: Response) => {
    const token = extractBearerToken(req.header('authorization'));
    const user = authenticateBearerToken(token, { allowPendingMfa: true });
    if (!user) {
      res.status(401).json({ ok: false, error: 'Authentication required.' });
      return;
    }
    res.json({
      ok: true,
      user,
      permissions: ROLE_DEFINITIONS[user.role].permissions,
      mfa_required: Boolean(user.mfaRequired),
      mfa_verified: Boolean(user.mfaVerified),
    });
  });

  app.get('/api/auth/users', (req: Request, res: Response) => {
    const token = extractBearerToken(req.header('authorization'));
    const user = authenticateBearerToken(token);
    if (!user) {
      res.status(401).json({ ok: false, error: 'Authentication required.' });
      return;
    }
    res.json({
      ok: true,
      users: listVisibleAccounts(user),
    });
  });

  app.post('/api/auth/users/:userId/verify', (req: Request, res: Response) => {
    const token = extractBearerToken(req.header('authorization'));
    const actor = authenticateBearerToken(token);
    if (!actor) {
      res.status(401).json({ ok: false, error: 'Authentication required.' });
      return;
    }
    const body = req.body as { decision?: unknown; role?: unknown; storeId?: unknown };
    const result = verifyAccountByAdmin({
      actor,
      targetUserId: req.params.userId ?? '',
      decision: body?.decision,
      role: body?.role,
      storeId: body?.storeId,
    });
    if (!result.ok) {
      res.status(result.status).json({ ok: false, error: result.error });
      return;
    }
    res.json({ ok: true, user: result.user });
  });

  app.patch('/api/auth/users/:userId/role', (req: Request, res: Response) => {
    const token = extractBearerToken(req.header('authorization'));
    const actor = authenticateBearerToken(token);
    if (!actor) {
      res.status(401).json({ ok: false, error: 'Authentication required.' });
      return;
    }
    const body = req.body as { role?: unknown; status?: unknown; storeId?: unknown };
    const result = updateAccountRoleOrStatus({
      actor,
      targetUserId: req.params.userId ?? '',
      role: body?.role,
      status: body?.status,
      storeId: body?.storeId,
    });
    if (!result.ok) {
      res.status(result.status).json({ ok: false, error: result.error });
      return;
    }
    res.json({ ok: true, user: result.user });
  });

  // Role permissions: anyone signed in can read the matrix (it decides what their screens show); only the administrator edits it.
  app.get('/api/auth/permissions', (req: Request, res: Response) => {
    const actor = authenticateBearerToken(extractBearerToken(req.header('authorization')), { allowPendingMfa: true });
    if (!actor) {
      res.status(401).json({ ok: false, error: 'Authentication required.' });
      return;
    }
    res.json({ ok: true, ...getPermissionMatrix() });
  });

  app.put('/api/auth/permissions/:role', (req: Request, res: Response) => {
    const actor = authenticateBearerToken(extractBearerToken(req.header('authorization')));
    if (!actor) {
      res.status(401).json({ ok: false, error: 'Authentication required.' });
      return;
    }
    const result = updateRolePermissions({
      actor,
      role: req.params.role,
      permissions: (req.body as { permissions?: unknown })?.permissions,
    });
    if (!result.ok) {
      res.status(result.status).json({ ok: false, error: result.error });
      return;
    }
    res.json({ ok: true, ...result.matrix });
  });

  app.post('/api/auth/permissions/:role/reset', (req: Request, res: Response) => {
    const actor = authenticateBearerToken(extractBearerToken(req.header('authorization')));
    if (!actor) {
      res.status(401).json({ ok: false, error: 'Authentication required.' });
      return;
    }
    const result = resetRolePermissions({ actor, role: req.params.role });
    if (!result.ok) {
      res.status(result.status).json({ ok: false, error: result.error });
      return;
    }
    res.json({ ok: true, ...result.matrix });
  });

  app.get('/api/auth/audit', async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const token = extractBearerToken(req.header('authorization'));
    const user = authenticateBearerToken(token);
    if (!user) {
      res.status(401).json({ ok: false, error: 'Authentication required.' });
      return;
    }
    // The administrator searches the whole history in the database (for investigations), page by page.
    // ?q= text in the person, action or summary; ?before= the next_before of the last page; ?limit= up to 200.
    if (isPlatformAdminActor(user) && isDatabaseEnabled()) {
      const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
      const before = Number.parseInt(String(req.query.before ?? ''), 10);
      const limitN = Math.min(200, Math.max(1, Number.parseInt(String(req.query.limit ?? '50'), 10) || 50));
      try {
        await flushDatabase();
        const pattern = q ? `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : '';
        const r = await getPool().query(
          `SELECT seq, data FROM rbac_audit
            WHERE ($1 = '' OR actor_user_id ILIKE $1 OR action ILIKE $1 OR data->>'summary' ILIKE $1 OR data->>'targetId' ILIKE $1)
              AND ($2::bigint IS NULL OR seq < $2)
            ORDER BY seq DESC LIMIT $3`,
          [pattern, Number.isFinite(before) && before > 0 ? before : null, limitN + 1]
        );
        const rows = r.rows as { seq: string; data: unknown }[];
        const page = rows.slice(0, limitN);
        res.json({
          ok: true,
          events: page.map((row) => row.data),
          next_before: rows.length > limitN ? Number(page[page.length - 1].seq) : null,
        });
        return;
      } catch (err) {
        log.warn('audit_search_failed', { error: err instanceof Error ? err.message : String(err) });
        // fall back to the recent events in memory
      }
    }
    res.json({
      ok: true,
      events: listVisibleRbacAudit(user),
      next_before: null,
    });
  });

  // Merchant Onboarding Endpoints (strictly enforce backend verification + read-only onboarding scopes)
  app.use('/api/onboarding', express.json({ limit: '64kb' }));
  app.use('/api/onboarding', (req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'no-store');
    const host = (req.header('x-forwarded-host') || req.header('host') || '').toLowerCase();
    const origin = req.header('origin');
    const secFetchSite = req.header('sec-fetch-site');

    if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
      res.status(403).json({ ok: false, error: 'Cross-origin onboarding access is forbidden.' });
      return;
    }
    if (origin && host) {
      try {
        const originHost = new URL(origin).host.toLowerCase();
        if (originHost !== host) {
          res.status(403).json({ ok: false, error: 'Origin mismatch on onboarding route.' });
          return;
        }
      } catch {
        res.status(403).json({ ok: false, error: 'Invalid Origin header.' });
        return;
      }
    }
    if (req.method !== 'GET' && req.header('x-requested-with') !== 'ReturnsFraudConsole') {
      res.status(403).json({ ok: false, error: 'Missing required X-Requested-With header.' });
      return;
    }
    next();
  });

  app.get('/api/onboarding/merchants', (req: Request, res: Response) => {
    const token = extractBearerToken(req.header('authorization'));
    const user = authenticateBearerToken(token);
    if (!user) {
      res.status(401).json({ ok: false, error: 'Authentication required.' });
      return;
    }
    res.json({
      ok: true,
      enforced_scopes: [...ONBOARDING_READ_ONLY_SCOPES],
      merchants: listMerchantOnboardings(user),
    });
  });

  // SHOP-03: shops are created only by "Provision Merchant" (POST /api/tenants), which makes the shop, its policy and its key.
  app.post('/api/onboarding/merchants', (_req: Request, res: Response) => {
    res.status(410).json({
      ok: false,
      error: 'This form was removed. Add a shop with Provision Merchant (Merchants & Scale), which creates the shop, its policy and its API key.',
    });
  });

  // =========================================================================
  // COLLABORATIVE ANALYST NOTES (/api/notes)
  // Allows operational roles (Fraud Analyst, Store Manager, Support Agent) to
  // collaborate and document decision override reasoning per return request.
  // =========================================================================
  const transcribeRateBuckets = new Map<string, number[]>();
  const TRANSCRIBE_RATE_WINDOW_MS = 60_000;
  const TRANSCRIBE_RATE_MAX_REQUESTS = 20;

  // Voice-to-text transcription endpoint for analyst investigation notes (10 MB audio ceiling)
  app.post(
    '/api/notes/transcribe',
    express.json({ limit: '10mb' }),
    async (req: Request, res: Response) => {
      res.setHeader('Cache-Control', 'no-store');
      const host = (req.header('x-forwarded-host') || req.header('host') || '').toLowerCase();
      const origin = req.header('origin');
      const secFetchSite = req.header('sec-fetch-site');

      if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
        res.status(403).json({ ok: false, error: 'Cross-origin transcription request is forbidden.' });
        return;
      }
      if (origin && host) {
        try {
          const originHost = new URL(origin).host.toLowerCase();
          if (originHost !== host) {
            res.status(403).json({ ok: false, error: 'Origin mismatch on transcription route.' });
            return;
          }
        } catch {
          res.status(403).json({ ok: false, error: 'Invalid Origin header.' });
          return;
        }
      }
      if (req.header('x-requested-with') !== 'ReturnsFraudConsole') {
        res.status(403).json({ ok: false, error: 'Missing required console request header.' });
        return;
      }

      const rbacToken = extractBearerToken(req.header('authorization'));
      if (!rbacToken) {
        res.status(401).json({
          ok: false,
          error: 'Platform Administrator authentication is required for voice transcription.',
        });
        return;
      }
      const actor = authenticateBearerToken(rbacToken);
      if (!actor) {
        res.status(401).json({ ok: false, error: 'Session expired. Please sign in again.' });
        return;
      }
      if (!authorizePermission(actor, 'queue:add_note')) {
        res.status(403).json({
          ok: false,
          error: 'Forbidden: Only the Platform Administrator can create or transcribe notes.',
        });
        return;
      }

      const ip = getClientIp(req);
      const now = Date.now();
      const recent = (transcribeRateBuckets.get(ip) ?? []).filter(
        (ts) => now - ts < TRANSCRIBE_RATE_WINDOW_MS
      );
      if (recent.length >= TRANSCRIBE_RATE_MAX_REQUESTS) {
        const oldest = recent[0] ?? now;
        const retryAfter = Math.max(
          1,
          Math.ceil((TRANSCRIBE_RATE_WINDOW_MS - (now - oldest)) / 1000)
        );
        res.setHeader('Retry-After', String(retryAfter));
        res.status(429).json({
          ok: false,
          error: `Voice transcription rate limit exceeded. Retry in ${retryAfter}s.`,
        });
        return;
      }
      recent.push(now);
      transcribeRateBuckets.set(ip, recent);

      const body = req.body as { audioBase64?: unknown; mimeType?: unknown };
      const validated = validateAudioTranscriptionPayload({
        audioBase64: body?.audioBase64,
        mimeType: body?.mimeType,
      });
      if (!validated.ok) {
        res.status(400).json({ ok: false, error: validated.error });
        return;
      }

      const ai = createGeminiClient();
      if (!ai) {
        res.status(503).json({
          ok: false,
          error:
            'Audio transcription service is not configured on the server. Use Live browser dictation or type your note.',
        });
        return;
      }

      const result = await transcribeAudio(ai as unknown as GeminiLike, validated, {
        apiVersion: GEMINI_API_VERSION,
        secrets: [process.env.GEMINI_API_KEY ?? ''],
      });
      if (!result.ok) {
        if (result.empty) {
          res.status(422).json({
            ok: false,
            error: 'No speech could be transcribed from the recording. Please speak clearly and retry.',
          });
          return;
        }
        res.status(result.failure.httpStatus).json({
          ok: false,
          error: result.failure.userMessage,
          error_code: result.failure.kind,
        });
        return;
      }
      const rawText = sanitizeModelTextOutput(result.text).slice(0, 1200).trim();
      if (!rawText) {
        res.status(422).json({
          ok: false,
          error: 'No speech could be transcribed from the recording. Please speak clearly and retry.',
        });
        return;
      }
      const injectionCheck = analyzePromptInjection(rawText);
      res.json({
        ok: true,
        transcript: injectionCheck.cleanedText.trim(),
        model: TRANSCRIBE_MODEL,
      });
    }
  );

  app.use('/api/notes', express.json({ limit: '64kb' }));
  app.use('/api/notes', (req: Request, res: Response, next: NextFunction) => {
    const host = (req.header('x-forwarded-host') || req.header('host') || '').toLowerCase();
    const origin = req.header('origin');
    const secFetchSite = req.header('sec-fetch-site');

    if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
      res.status(403).json({ ok: false, error: 'Cross-origin notes request is forbidden.' });
      return;
    }
    if (origin && host) {
      try {
        const originHost = new URL(origin).host.toLowerCase();
        if (originHost !== host) {
          res.status(403).json({ ok: false, error: 'Origin mismatch on notes route.' });
          return;
        }
      } catch {
        res.status(403).json({ ok: false, error: 'Invalid Origin header.' });
        return;
      }
    }
    if (req.method !== 'GET' && req.header('x-requested-with') !== 'ReturnsFraudConsole') {
      res.status(403).json({ ok: false, error: 'Missing required console request header.' });
      return;
    }
    next();
  });

  app.get('/api/notes', (req: Request, res: Response) => {
    const reader = authenticateBearerToken(extractBearerToken(req.header('authorization')));
    if (!reader) {
      res.status(401).json({ ok: false, error: 'Authentication required to read analyst notes.' });
      return;
    }
    // Internal analyst notes are for staff only. A merchant user gets none.
    if (!isExemptOperationalRole(reader.role) && !isPlatformAdminActor(reader)) {
      res.json({ ok: true, notes: [] });
      return;
    }
    const requestIdFilter =
      typeof req.query.requestId === 'string' ? req.query.requestId.trim() : '';
    const limit = shopLimitOf(reader);
    const notes = (requestIdFilter
      ? collaborativeNotes.filter((n) => n.requestId === requestIdFilter)
      : collaborativeNotes
    ).filter((n) => {
      if (limit === null) return true;
      const shop = shopOfReturn(n.requestId);
      return shop === null ? n.authorUid === reader.uid : canSeeShop(limit, shop);
    });
    res.json({ ok: true, notes: notes.slice(0, 300) });
  });

  app.post('/api/notes', (req: Request, res: Response) => {
    const token = extractBearerToken(req.header('authorization'));
    const actor = authenticateBearerToken(token);
    if (!actor) {
      res.status(401).json({ ok: false, error: 'Authentication required to post analyst notes.' });
      return;
    }
    if (!authorizePermission(actor, 'queue:add_note')) {
      res.status(403).json({
        ok: false,
        error:
          'Your role does not include the queue:add_note permission. Read-only merchant accounts cannot create notes.',
      });
      return;
    }

    const body = req.body as {
      requestId?: unknown;
      content?: unknown;
      category?: unknown;
    };
    const validated = validateReturnNoteInput({
      requestId: body?.requestId,
      content: body?.content,
      category: body?.category,
    });
    if (!validated.ok) {
      res.status(400).json({ ok: false, error: validated.error });
      return;
    }

    const noteShop = shopOfReturn(validated.requestId);
    if (noteShop !== null && !canSeeShop(shopLimitOf(actor), noteShop)) {
      res.status(403).json({ ok: false, error: 'This return belongs to another shop.' });
      return;
    }

    const note: ReturnRequestNote = {
      noteId: `note_${crypto.randomBytes(6).toString('hex')}`,
      requestId: validated.requestId,
      authorUid: actor.uid,
      authorUserId: actor.userId,
      authorName: actor.displayName,
      authorRole: actor.role,
      category: validated.category,
      content: validated.content,
      createdAt: new Date().toISOString(),
    };
    collaborativeNotes.unshift(note);
    if (collaborativeNotes.length > MAX_NOTES) {
      collaborativeNotes.length = MAX_NOTES;
    }
    res.status(201).json({ ok: true, note });
  });

  // =========================================================================
  // WORKSPACE ITEMS (/api/workspace/:kind): everything the screens used to keep in
  // the browser (rule templates, email report templates and send log, case reviews,
  // queue overrides and flags, returns added to the queue, usage analytics).
  // Saved in PostgreSQL; the browser keeps nothing.
  // =========================================================================
  // read / write = the permissions that allow it (any one is enough). null = no extra check.
  // Everyone except the administrator gets only the items of their own shop (see canSeeItem).
  const WORKSPACE_KINDS: Record<
    string,
    {
      read: RbacPermission[] | null;
      write: RbacPermission[] | null;
      maxItems: number;
      maxBytes: number;
      perOwner?: boolean;
      audit?: 'queue_override' | 'flag_updated' | 'policy_updated';
    }
  > = {
    policy_template: { read: ['rules:view'], write: ['rules:edit'], maxItems: 200, maxBytes: 80_000, audit: 'policy_updated' },
    email_report_template: { read: ['email_reports:view'], write: ['email_reports:manage_templates'], maxItems: 200, maxBytes: 80_000 },
    email_dispatch_log: { read: ['email_reports:view'], write: ['email_reports:manage_templates'], maxItems: 500, maxBytes: 20_000 },
    case_review: { read: ['audit_logs:view', 'queue:view'], write: ['queue:add_note', 'queue:override_decision'], maxItems: 5000, maxBytes: 8_000 },
    queue_override: { read: ['queue:view'], write: ['queue:override_decision'], maxItems: 10_000, maxBytes: 1_000, audit: 'queue_override' },
    queue_flag: { read: ['queue:view'], write: ['queue:flag'], maxItems: 10_000, maxBytes: 1_000, audit: 'flag_updated' },
    queue_return: {
      read: ['queue:view'],
      write: ['queue:simulate_incoming', 'evaluator:add_to_queue', 'events_hub:ingest', 'queue:remove'],
      maxItems: 5000,
      maxBytes: 60_000,
    },
    analytics_event: { read: null, write: null, maxItems: 2000, maxBytes: 4_000, perOwner: true },
  };
  const WORKSPACE_ID_REGEX = /^[A-Za-z0-9_.:@-]{1,128}$/;
  /** Kinds whose items belong to the shop that saved them (the others belong to the return's shop). */
  const SHOP_OWNED_KINDS = new Set(['policy_template', 'email_report_template', 'email_dispatch_log']);
  /** Shop of a return, from the saved queue or the decision history. null = not known. */
  function shopOfReturn(id: string): string | null {
    const queued = workspaceItems.get(`queue_return:${id}`)?.data as { request?: { merchant_id?: unknown } } | undefined;
    if (queued?.request) return normalizeShopId(queued.request.merchant_id);
    const scored = decisionLedger.find((d) => d.request_id === id || d.decision_id === id);
    return scored ? normalizeShopId(scored.merchant_id) : null;
  }
  /** Shop an item belongs to; null = the administrator (all shops). */
  function itemShop(w: WorkspaceItem): ShopLimit {
    if (w.kind === 'queue_return') {
      return normalizeShopId((w.data as { request?: { merchant_id?: unknown } })?.request?.merchant_id);
    }
    if (!SHOP_OWNED_KINDS.has(w.kind)) {
      const shop = shopOfReturn(w.id);
      if (shop !== null) return shop;
    }
    return w.shopId !== undefined ? w.shopId : accountShopLimit(w.ownerUserId);
  }
  const canSeeItem = (limit: ShopLimit, w: WorkspaceItem): boolean => limit === null || canSeeShop(limit, itemShop(w));
  /** Settings saved by a shop get their own key, so two shops can use the same item id. */
  const workspaceKey = (kind: string, id: string, actor: AuthenticatedUser): string => {
    if (WORKSPACE_KINDS[kind].perOwner) return `${kind}:${actor.userId}:${id}`;
    const limit = shopLimitOf(actor);
    return limit !== null && SHOP_OWNED_KINDS.has(kind) ? `${kind}:${limit}:${id}` : `${kind}:${id}`;
  };

  app.use('/api/workspace', express.json({ limit: '512kb' }));
  app.use('/api/workspace', (req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'no-store');
    const host = (req.header('x-forwarded-host') || req.header('host') || '').toLowerCase();
    const origin = req.header('origin');
    const secFetchSite = req.header('sec-fetch-site');
    if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
      res.status(403).json({ ok: false, error: 'Cross-origin workspace access is forbidden.' });
      return;
    }
    if (origin && host) {
      try {
        if (new URL(origin).host.toLowerCase() !== host) {
          res.status(403).json({ ok: false, error: 'Origin mismatch on workspace route.' });
          return;
        }
      } catch {
        res.status(403).json({ ok: false, error: 'Invalid Origin header.' });
        return;
      }
    }
    if (req.method !== 'GET' && req.header('x-requested-with') !== 'ReturnsFraudConsole') {
      res.status(403).json({ ok: false, error: 'Missing required console request header.' });
      return;
    }
    next();
  });

  const workspaceActor = (req: Request, res: Response, kind: string, write: boolean) => {
    const spec = WORKSPACE_KINDS[kind];
    if (!spec) {
      res.status(404).json({ ok: false, error: 'Unknown workspace item type.' });
      return null;
    }
    const actor = authenticateBearerToken(extractBearerToken(req.header('authorization')));
    if (!actor) {
      res.status(401).json({ ok: false, error: 'Authentication required.' });
      return null;
    }
    const needed = write ? spec.write : spec.read;
    if (needed) {
      const allowed = write
        ? needed.some((perm) => authorizePermission(actor, perm))
        : isPlatformAdminActor(actor) || needed.some((perm) => canPerformMutation(actor, perm) || hasPermission(actor.role, perm));
      if (!allowed) {
        res.status(403).json({
          ok: false,
          error: write
            ? 'Read-only mode: your role does not have permission to change this.'
            : 'Your role does not have permission to see this.',
        });
        return null;
      }
    }
    return { actor, spec };
  };

  // Over the limit, the oldest items are removed: only the saver's own (per-person kinds) or only
  // the same shop's, so one shop's activity can never delete another shop's data.
  const workspaceTrim = (kind: string, ownerUserId: string, savedItems: WorkspaceItem[]) => {
    const spec = WORKSPACE_KINDS[kind];
    if (spec.perOwner) {
      const mine = Array.from(workspaceItems.values())
        .filter((w) => w.kind === kind && w.ownerUserId === ownerUserId)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      for (const extra of mine.slice(spec.maxItems)) workspaceItems.delete(extra.key);
      return;
    }
    const shops = new Set<ShopLimit>(savedItems.map((w) => itemShop(w) || null));
    for (const shop of shops) {
      const sameShop = Array.from(workspaceItems.values())
        .filter((w) => w.kind === kind && (itemShop(w) || null) === shop)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      for (const extra of sameShop.slice(spec.maxItems)) workspaceItems.delete(extra.key);
    }
  };

  const workspaceUpsert = (
    kind: string,
    id: string,
    data: unknown,
    actor: AuthenticatedUser
  ): { ok: true; item: WorkspaceItem } | { ok: false; error: string } => {
    const spec = WORKSPACE_KINDS[kind];
    if (!WORKSPACE_ID_REGEX.test(id)) return { ok: false, error: 'Invalid item id.' };
    if (data === undefined || data === null || typeof data !== 'object') {
      return { ok: false, error: 'data must be an object.' };
    }
    if (JSON.stringify(data).length > spec.maxBytes) {
      return { ok: false, error: `Item is too large (limit ${spec.maxBytes} characters).` };
    }
    const key = workspaceKey(kind, id, actor);
    const limit = shopLimitOf(actor);
    const now = new Date().toISOString();
    const existing = workspaceItems.get(key);
    if (limit !== null && !spec.perOwner) {
      const otherShop = { ok: false as const, error: 'This belongs to another shop.' };
      if (limit === '') return { ok: false, error: 'No shop is assigned to your account.' };
      if (existing && !canSeeItem(limit, existing)) return otherShop;
      if (kind === 'queue_return') {
        const request = (data as { request?: { merchant_id?: unknown } }).request;
        if (!request || typeof request !== 'object') return { ok: false, error: 'data.request is required.' };
        if (request.merchant_id && !canSeeShop(limit, request.merchant_id)) return otherShop;
        request.merchant_id = limit;
      } else if (!SHOP_OWNED_KINDS.has(kind)) {
        const shop = shopOfReturn(id);
        if (shop !== null && shop !== limit) return otherShop;
      }
    }
    // QUEUE-01: the server records who made a decision or flag change and when (the browser cannot set this).
    if (kind === 'queue_override' || kind === 'queue_flag') {
      const field = kind === 'queue_override' ? 'action' : 'flagged';
      const incoming = data as Record<string, unknown>;
      const before = (existing?.data ?? {}) as Record<string, unknown>;
      const unchanged = existing && before[field] === incoming[field] && typeof before.by === 'object';
      for (const k of ['by', 'at']) delete incoming[k];
      if (unchanged) {
        incoming.by = before.by;
        incoming.at = before.at;
      } else {
        incoming.by = {
          userId: actor.userId,
          name: actor.displayName,
          role: actor.role,
        };
        incoming.at = now;
      }
    }
    const item: WorkspaceItem = {
      key,
      kind,
      id,
      ownerUserId: actor.userId,
      data,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      shopId: existing ? existing.shopId : limit,
    };
    workspaceItems.set(key, item);
    return { ok: true, item };
  };

  const workspaceAudit = (kind: string, actor: AuthenticatedUser, ids: string[], verb: string) => {
    const action = WORKSPACE_KINDS[kind].audit;
    if (!action || ids.length === 0) return;
    recordRbacAudit({
      actorUid: actor.uid,
      actorUserId: actor.userId,
      actorRole: actor.role,
      action,
      targetId: ids[0].replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 128) || 'workspace',
      summary: `${verb} ${kind.replace(/_/g, ' ')}${ids.length > 1 ? ` (${ids.length} items)` : ''}`.slice(0, 240),
    });
  };

  const publicWorkspaceItem = (w: WorkspaceItem) => ({
    id: w.id,
    data: w.data,
    ownerUserId: w.ownerUserId,
    createdAt: w.createdAt,
    updatedAt: w.updatedAt,
  });

  // ---- Customer replies: email a drafted reply to the customer of a return in the queue.
  // The address always comes from the saved return (never from the browser), and only people who
  // can act on that return (same shop, or the administrator) can send.
  app.get('/api/customer-replies/config', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const actor = authenticateBearerToken(extractBearerToken(req.header('authorization')));
    if (!actor) {
      res.status(401).json({ ok: false, error: 'Authentication required.' });
      return;
    }
    res.json({ ok: true, mail_configured: isMailConfigured() });
  });
  // Daily limits, so a misused account cannot send bulk mail from the shared Gmail (Google would block it).
  const replyLimit = (name: string, fallback: number) => {
    const n = Number(process.env[name]);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
  };
  const REPLY_DAY_MS = 24 * 60 * 60 * 1000;
  const replySends: { at: number; uid: string }[] = [];
  let replySendsSeeded = false;
  const seedReplySends = async () => {
    if (replySendsSeeded) return;
    replySendsSeeded = true;
    try {
      const r = await getPool().query(
        "SELECT data->>'actorUid' AS uid, created_at FROM rbac_audit WHERE action = 'customer_reply_sent' AND created_at > now() - interval '24 hours' AND data->>'summary' LIKE 'Emailed%'"
      );
      for (const row of r.rows as { uid: string | null; created_at: Date }[]) {
        replySends.push({ at: new Date(row.created_at).getTime(), uid: row.uid ?? '' });
      }
    } catch {
      // No database (tests or a short outage): start counting from now.
    }
  };
  const replyQuota = (uid: string) => {
    const cutoff = Date.now() - REPLY_DAY_MS;
    while (replySends.length && replySends[0].at < cutoff) replySends.shift();
    replySends.sort((a, b) => a.at - b.at);
    const mine = replySends.filter((x) => x.uid === uid).length;
    const perUser = replyLimit('CUSTOMER_REPLY_DAILY_PER_USER', 50);
    const total = replyLimit('CUSTOMER_REPLY_DAILY_TOTAL', 200);
    if (mine >= perUser) return `You have sent ${perUser} customer emails in the last 24 hours, the daily limit. Try again tomorrow.`;
    if (replySends.length >= total) return `The app has sent ${total} customer emails in the last 24 hours, the daily limit. Try again tomorrow.`;
    return null;
  };
  // Only a return the server itself received (API, webhook or platform) can be emailed, with the address
  // it arrived with. A return typed into the app cannot, so nobody can email an address of their choice.
  const receivedReturn = async (requestId: string): Promise<DecisionLedgerRecord | null> => {
    const inMemory = decisionLedger.find((d) => d.request_id === requestId);
    if (inMemory) return inMemory;
    try {
      const r = await getPool().query(
        'SELECT data FROM decisions WHERE request_id = $1 ORDER BY scored_at DESC NULLS LAST, seq DESC LIMIT 1',
        [requestId]
      );
      return (r.rows[0]?.data as DecisionLedgerRecord | undefined) ?? null;
    } catch {
      return null;
    }
  };
  app.post('/api/customer-replies/send', express.json({ limit: '32kb' }), async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const secFetchSite = req.header('sec-fetch-site');
    if ((secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') || req.header('x-requested-with') !== 'ReturnsFraudConsole') {
      res.status(403).json({ ok: false, error: 'Cross-origin request is forbidden.' });
      return;
    }
    const actor = authenticateBearerToken(extractBearerToken(req.header('authorization')));
    if (!actor) {
      res.status(401).json({ ok: false, error: 'Authentication required.' });
      return;
    }
    if (!authorizePermission(actor, 'queue:add_note')) {
      res.status(403).json({ ok: false, error: 'Your role cannot contact customers.' });
      return;
    }
    const body = (req.body ?? {}) as { requestId?: unknown; subject?: unknown; message?: unknown };
    const requestId = typeof body.requestId === 'string' ? body.requestId.trim().slice(0, 128) : '';
    const subject = typeof body.subject === 'string' ? body.subject.replace(/[\r\n]+/g, ' ').trim().slice(0, 200) : '';
    const message = typeof body.message === 'string' ? body.message.trim().slice(0, 8000) : '';
    if (!requestId || !subject || !message) {
      res.status(400).json({ ok: false, error: 'A return, a subject and a message are required.' });
      return;
    }
    const queued = workspaceItems.get(`queue_return:${requestId}`)?.data as
      | { request?: { merchant_id?: string; customer?: { email?: string } } }
      | undefined;
    if (!queued?.request) {
      res.status(404).json({ ok: false, error: 'This return is not in the saved queue.' });
      return;
    }
    const shop = (queued.request.merchant_id ?? '').trim().toLowerCase();
    if (!canSeeShop(shopLimitOf(actor), shop)) {
      res.status(403).json({ ok: false, error: 'This return belongs to another shop.' });
      return;
    }
    const received = await receivedReturn(requestId);
    const receivedShop = (received?.merchant_id ?? received?.request?.merchant_id ?? '').trim().toLowerCase();
    if (!received || (receivedShop && receivedShop !== shop)) {
      res.status(409).json({ ok: false, error: 'Only returns received from your returns platform can be emailed. Copy the reply for this one instead.' });
      return;
    }
    // Test returns (from the console) can be emailed only by the administrator, to try the feature.
    if (received.is_test && !isPlatformAdminActor(actor)) {
      res.status(409).json({ ok: false, error: 'This is a test return, so it cannot be emailed. Copy the reply instead.' });
      return;
    }
    const to = (received.request?.customer?.email ?? '').trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
      res.status(400).json({ ok: false, error: 'This return has no valid customer email address.' });
      return;
    }
    if (!isMailConfigured()) {
      res.status(503).json({ ok: false, error: 'Email is not set up on the server yet, so the reply cannot be sent. Copy it instead.' });
      return;
    }
    const rl = checkAuthRateLimit(`customer_reply:${actor.uid}`);
    if (!rl.allowed) {
      res.setHeader('Retry-After', String(rl.retryAfterSeconds));
      res.status(429).json({ ok: false, error: `Too many replies sent. Try again in ${rl.retryAfterSeconds}s.` });
      return;
    }
    await seedReplySends();
    const overLimit = replyQuota(actor.uid);
    if (overLimit) {
      res.status(429).json({ ok: false, error: overLimit });
      return;
    }
    // Count before sending, so parallel clicks cannot slip past the limit.
    const slot = { at: Date.now(), uid: actor.uid };
    replySends.push(slot);
    // The customer's answer goes to the shop (its owner), and the shop's name is shown as the sender.
    const tenant = shop ? getMerchantTenantById(shop) : null;
    const replyTo = shopContactEmail(shop) ?? undefined;
    const paragraphs = message.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
    const sent = await sendEmail({
      to,
      subject,
      text: message,
      html: renderEmailHtml(subject, paragraphs),
      replyTo,
      fromName: tenant?.name,
    });
    if (!sent) replySends.splice(replySends.indexOf(slot), 1);
    recordRbacAudit({
      actorUid: actor.uid,
      actorUserId: actor.userId,
      actorRole: actor.role,
      action: 'customer_reply_sent',
      targetId: requestId.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 128) || 'return',
      summary: `${sent ? 'Emailed' : 'Could NOT email'} the customer of ${requestId}: "${subject}"`.slice(0, 240),
    });
    if (!sent) {
      res.status(502).json({ ok: false, error: 'The email service did not accept the message. Try again later.' });
      return;
    }
    res.json({ ok: true, sent_to: to, reply_to: replyTo ?? null });
  });

  // QUEUE-01: tell the returns platform about a changed decision (URL set in Admin Panel > Connections).
  const notifyReturnsPlatform = (item: WorkspaceItem, actor: AuthenticatedUser) => {
    if (item.kind !== 'queue_override') return;
    const data = item.data as { action?: string; at?: string; by?: { userId?: string; name?: string; role?: string } };
    if (data.at !== item.updatedAt) return; // nothing new was decided
    const queued = workspaceItems.get(`queue_return:${item.id}`)?.data as
      | { request?: { merchant_id?: string } }
      | undefined;
    // The shop's own returns platform URL, else the default (Admin Panel > Connections), else the server setting.
    const url = returnsCallbackUrlFor(queued?.request?.merchant_id);
    if (!url) return;
    const payload = JSON.stringify({
      event: 'return.decision_overridden',
      request_id: item.id,
      merchant_id: queued?.request?.merchant_id ?? null,
      decision: data.action,
      overridden_by: data.by?.userId ?? actor.userId,
      overridden_by_role: data.by?.role ?? actor.role,
      overridden_at: data.at,
    });
    const secret = getConfiguredSecret('RMS_WEBHOOK_SECRET');
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (secret) Object.assign(headers, signWebhook(secret, payload).headers);
    const record = (ok: boolean, detail: string) =>
      recordRbacAudit({
        actorUid: actor.uid,
        actorUserId: actor.userId,
        actorRole: actor.role,
        action: 'queue_override',
        targetId: item.id.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 128) || 'override',
        summary: `Returns platform ${ok ? 'notified' : 'could NOT be notified'} of override: ${detail}`.slice(0, 240),
      });
    const safe = validateWebhookUrl(url);
    if (!safe.ok) {
      record(false, safe.error);
      return;
    }
    void assertPublicHostResolution(safe.url)
      .then(() => fetch(safe.url, { method: 'POST', headers, body: payload, redirect: 'manual', signal: AbortSignal.timeout(5000) }))
      .then((r) => record(r.ok, `HTTP ${r.status}`))
      .catch((e: unknown) => record(false, e instanceof Error ? e.message : 'network error'));
  };

  app.get('/api/workspace/:kind', (req: Request, res: Response) => {
    const kind = String(req.params.kind);
    const ctx = workspaceActor(req, res, kind, false);
    if (!ctx) return;
    const limit = shopLimitOf(ctx.actor);
    // Optional paging: ?limit=100&offset=0 (default: the newest items, up to the type's maximum).
    // Each shop keeps up to the maximum, so the administrator (who sees every shop) can page past it.
    const limitQ = Number.parseInt(String(req.query.limit ?? ''), 10);
    const paging = Number.isFinite(limitQ) && limitQ > 0;
    const sorted = Array.from(workspaceItems.values())
      .filter((w) => w.kind === kind && (!ctx.spec.perOwner || w.ownerUserId === ctx.actor.userId))
      .filter((w) => ctx.spec.perOwner || canSeeItem(limit, w))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const all = paging ? sorted : sorted.slice(0, ctx.spec.maxItems);
    const offsetQ = Math.max(0, Number.parseInt(String(req.query.offset ?? '0'), 10) || 0);
    const page = Number.isFinite(limitQ) && limitQ > 0 ? all.slice(offsetQ, offsetQ + Math.min(limitQ, 1000)) : all;
    res.json({
      ok: true,
      items: page.map(publicWorkspaceItem),
      total: all.length,
      next_offset: offsetQ + page.length < all.length && Number.isFinite(limitQ) && limitQ > 0 ? offsetQ + page.length : null,
    });
  });

  app.put('/api/workspace/:kind/:id', (req: Request, res: Response) => {
    const kind = String(req.params.kind);
    const ctx = workspaceActor(req, res, kind, true);
    if (!ctx) return;
    const result = workspaceUpsert(kind, String(req.params.id), (req.body as { data?: unknown })?.data, ctx.actor);
    if (!result.ok) {
      res.status(400).json(result);
      return;
    }
    workspaceTrim(kind, ctx.actor.userId, [result.item]);
    workspaceAudit(kind, ctx.actor, [result.item.id], 'Saved');
    notifyReturnsPlatform(result.item, ctx.actor);
    res.json({ ok: true, item: publicWorkspaceItem(result.item) });
  });

  // Save several items at once (for example "mark 12 returns as denied").
  app.post('/api/workspace/:kind/bulk', (req: Request, res: Response) => {
    const kind = String(req.params.kind);
    const ctx = workspaceActor(req, res, kind, true);
    if (!ctx) return;
    const list = (req.body as { items?: unknown })?.items;
    if (!Array.isArray(list) || list.length === 0 || list.length > 500) {
      res.status(400).json({ ok: false, error: 'items must be a list of 1 to 500 entries.' });
      return;
    }
    const saved: WorkspaceItem[] = [];
    for (const entry of list as Array<{ id?: unknown; data?: unknown }>) {
      const result = workspaceUpsert(kind, String(entry?.id ?? ''), entry?.data, ctx.actor);
      if (!result.ok) {
        res.status(400).json({ ok: false, error: result.error });
        return;
      }
      saved.push(result.item);
    }
    workspaceTrim(kind, ctx.actor.userId, saved);
    workspaceAudit(kind, ctx.actor, saved.map((i) => i.id), 'Saved');
    saved.forEach((i) => notifyReturnsPlatform(i, ctx.actor));
    res.json({ ok: true, items: saved.map(publicWorkspaceItem) });
  });

  app.delete('/api/workspace/:kind/:id', (req: Request, res: Response) => {
    const kind = String(req.params.kind);
    const ctx = workspaceActor(req, res, kind, true);
    if (!ctx) return;
    const id = String(req.params.id);
    const key = workspaceKey(kind, id, ctx.actor);
    const found = workspaceItems.get(key);
    if (found && !ctx.spec.perOwner && !canSeeItem(shopLimitOf(ctx.actor), found)) {
      res.status(403).json({ ok: false, error: 'This belongs to another shop.' });
      return;
    }
    const removed = workspaceItems.delete(key);
    if (removed) workspaceAudit(kind, ctx.actor, [id], 'Removed');
    res.json({ ok: true, removed });
  });

  // Remove several items, or (no body) every item of this type (own items only for analytics).
  app.delete('/api/workspace/:kind', (req: Request, res: Response) => {
    const kind = String(req.params.kind);
    const ctx = workspaceActor(req, res, kind, true);
    if (!ctx) return;
    const ids = (req.body as { ids?: unknown } | undefined)?.ids;
    const wanted = Array.isArray(ids) ? new Set(ids.map(String)) : null;
    const removedIds: string[] = [];
    const removable: WorkspaceItem[] = [];
    for (const w of Array.from(workspaceItems.values())) {
      if (w.kind !== kind) continue;
      if (ctx.spec.perOwner && w.ownerUserId !== ctx.actor.userId) continue;
      if (wanted && !wanted.has(w.id)) continue;
      if (!ctx.spec.perOwner && !canSeeItem(shopLimitOf(ctx.actor), w)) continue;
      removable.push(w);
    }
    // Delete after checking all, so a return's shop is still known while its overrides are checked.
    for (const w of removable) {
      workspaceItems.delete(w.key);
      removedIds.push(w.id);
    }
    workspaceAudit(kind, ctx.actor, removedIds, 'Removed');
    res.json({ ok: true, removed: removedIds.length });
  });

  // =========================================================================
  // MULTI-MERCHANT SCALE CONTROL PLANE (/api/tenants/*)
  // Tenant provisioning, isolated quotas, per-merchant policies & API key rotation
  // =========================================================================
  app.use('/api/tenants', express.json({ limit: '64kb' }));

  registerRecordRoutes(app, {
    authenticate: (r) => authenticateBearerToken(extractBearerToken(r.header('authorization'))),
    authorize: (user, permission) => authorizePermission(user, permission),
    notes: collaborativeNotes,
    countDecisionsForShop: async (shopId) => {
      await flushDatabase();
      const r = await getPool().query('SELECT count(*)::int AS n FROM decisions WHERE merchant_id = $1', [shopId]);
      return Number(r.rows[0]?.n ?? 0);
    },
  });

  // Administrator-only health numbers (CODE-02).
  app.get('/api/admin/metrics', (req: Request, res: Response) => {
    const actor = authenticateBearerToken(extractBearerToken(req.header('authorization')));
    if (!actor || !isPlatformAdminActor(actor)) {
      res.status(actor ? 403 : 401).json({ ok: false, error: 'Only the Platform Administrator can read metrics.' });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, metrics: getMetrics() });
  });


  app.use('/api/tenants', (req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'no-store');
    const host = (req.header('x-forwarded-host') || req.header('host') || '').toLowerCase();
    const origin = req.header('origin');
    const secFetchSite = req.header('sec-fetch-site');

    if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
      res.status(403).json({ ok: false, error: 'Cross-origin tenant control-plane access is forbidden.' });
      return;
    }
    if (origin && host) {
      try {
        const originHost = new URL(origin).host.toLowerCase();
        if (originHost !== host) {
          res.status(403).json({ ok: false, error: 'Origin mismatch on tenant route.' });
          return;
        }
      } catch {
        res.status(403).json({ ok: false, error: 'Invalid Origin header.' });
        return;
      }
    }
    if (req.method !== 'GET' && req.header('x-requested-with') !== 'ReturnsFraudConsole') {
      res.status(403).json({ ok: false, error: 'Missing required X-Requested-With header.' });
      return;
    }
    next();
  });

  const fleetFilter = (actor: AuthenticatedUser) => {
    const limit = shopLimitOf(actor);
    return limit === null ? undefined : { merchantIdFilter: limit || '__no_access__' };
  };

  app.get('/api/tenants', (req: Request, res: Response) => {
    const token = extractBearerToken(req.header('authorization'));
    const actor = authenticateBearerToken(token);
    if (!actor) {
      res.status(401).json({ ok: false, error: 'Authentication required to view merchant tenants.' });
      return;
    }
    const requestedFilter =
      typeof req.query.merchantId === 'string' && MERCHANT_ID_REGEX.test(req.query.merchantId.trim().toLowerCase())
        ? req.query.merchantId.trim().toLowerCase()
        : undefined;

    if (!actor) {
      res.status(401).json({ ok: false, error: 'Authentication required.' });
      return;
    }
    // Everyone except the administrator sees only their own shop. No shop = nothing.
    const limit = shopLimitOf(actor);
    const merchantIdFilter = limit === null ? requestedFilter : limit || '__no_access__';

    const { tenants: allTenants, fleet } = listMerchantTenants({ merchantIdFilter });
    // API-11: only the administrator sees key prefixes.
    const seesKeys = isPlatformAdminActor(actor);
    const tenants = seesKeys
      ? allTenants
      : allTenants.map((t) => ({ ...t, apiKeys: t.apiKeys.map((k) => ({ ...k, keyPrefix: '' })) }));
    res.json({ ok: true, tenants, fleet });
  });

  app.post('/api/tenants', (req: Request, res: Response) => {
    const token = extractBearerToken(req.header('authorization'));
    const actor = authenticateBearerToken(token);
    if (!actor) {
      res.status(401).json({ ok: false, error: 'Authentication required to provision merchant tenants.' });
      return;
    }
    if (!isPlatformAdminActor(actor) || !authorizePermission(actor, 'tenants:manage')) {
      res.status(403).json({
        ok: false,
        error: 'Forbidden: Only the Platform Administrator can create shops.',
      });
      return;
    }

    const body = req.body as {
      name?: unknown;
      domain?: unknown;
      platform?: unknown;
      region?: unknown;
      planTier?: unknown;
      requestedScopes?: unknown;
    };

    const result = provisionMerchantTenant({
      name: body?.name,
      domain: body?.domain,
      platform: body?.platform,
      region: body?.region,
      planTier: body?.planTier,
      requestedScopes: body?.requestedScopes,
    });
    if (!result.ok) {
      res.status(result.status).json({ ok: false, error: result.error });
      return;
    }

    const { fleet } = listMerchantTenants();
    res.status(201).json({
      ok: true,
      tenant: result.tenant,
      initialApiKey: result.initialApiKey,
      fleet,
    });
  });

  const auditShop = (
    actor: AuthenticatedUser,
    action: 'plan_changed' | 'api_key_rotated' | 'shop_counters_reset' | 'burst_test_run' | 'shop_status_changed' | 'payment_recorded' | 'payment_voided' | 'billing_prices_updated',
    targetId: string,
    summary: string
  ) =>
    recordRbacAudit({
      actorUid: actor.uid,
      actorUserId: actor.userId,
      actorRole: actor.role,
      action,
      targetId: targetId.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 128) || 'shop',
      summary: summary.slice(0, 240),
    });

  app.patch('/api/tenants/:merchantId', (req: Request, res: Response) => {
    const token = extractBearerToken(req.header('authorization'));
    const actor = authenticateBearerToken(token);
    if (!actor) {
      res.status(401).json({ ok: false, error: 'Authentication required to modify merchant tenants.' });
      return;
    }
    if (!canSeeShop(shopLimitOf(actor), req.params.merchantId)) {
      res.status(403).json({ ok: false, error: 'You can only manage your own shop.' });
      return;
    }
    if (!authorizePermission(actor, 'tenants:manage')) {
      res.status(403).json({
        ok: false,
        error: 'Forbidden: Only Fraud Analysts and Store Managers can update merchant tenants.',
      });
      return;
    }

    const merchantId = String(req.params.merchantId ?? '');
    const body = req.body as {
      status?: unknown;
      planTier?: unknown;
      manualReviewThreshold?: unknown;
      denyThreshold?: unknown;
      highValueThreshold?: unknown;
      reason?: unknown;
    };

    // SHOP-06: only the Platform Administrator can change a shop's plan, and must say why.
    const before = getMerchantTenantById(merchantId.trim().toLowerCase());
    if (body?.status !== undefined && before && body.status !== before.status && !isPlatformAdminActor(actor)) {
      res.status(403).json({ ok: false, error: 'Only the Platform Administrator can turn a shop on or off.' });
      return;
    }
    const wantsPlanChange = body?.planTier !== undefined && before !== null && body.planTier !== before.planTier;
    const planReason = typeof body?.reason === 'string' ? body.reason.trim() : '';
    if (wantsPlanChange) {
      if (!isPlatformAdminActor(actor) || !authorizePermission(actor, 'admin:panel')) {
        res.status(403).json({ ok: false, error: 'Only the Platform Administrator can change a shop\'s plan.' });
        return;
      }
      if (planReason.length < 5 || planReason.length > 300) {
        res.status(400).json({ ok: false, error: 'Give a reason for the plan change (5 to 300 characters).' });
        return;
      }
    }

    const canEditPolicy = authorizePermission(actor, 'rules:edit');
    const result = updateMerchantTenant(
      merchantId,
      {
        status: body?.status,
        planTier: body?.planTier,
        manualReviewThreshold: body?.manualReviewThreshold,
        denyThreshold: body?.denyThreshold,
        highValueThreshold: body?.highValueThreshold,
      },
      canEditPolicy
    );
    if (!result.ok) {
      res.status(result.status).json({ ok: false, error: result.error });
      return;
    }
    if (result.planChange) {
      recordPlanChange({
        merchantId: result.tenant.merchantId,
        from: result.planChange.from,
        to: result.planChange.to,
        changedBy: actor.userId,
        reason: planReason,
      });
      auditShop(actor, 'plan_changed', result.tenant.merchantId, `Plan ${result.planChange.from} -> ${result.planChange.to}: ${planReason}`);
    }
    if (body?.status !== undefined && before && body.status !== before.status) {
      auditShop(actor, 'shop_status_changed', result.tenant.merchantId, `Shop status ${before.status} -> ${String(body.status)}`);
    }

    const { fleet } = listMerchantTenants(fleetFilter(actor));
    res.json({ ok: true, tenant: result.tenant, fleet });
  });

  app.post('/api/tenants/:merchantId/keys', (req: Request, res: Response) => {
    const token = extractBearerToken(req.header('authorization'));
    const actor = authenticateBearerToken(token);
    if (!actor) {
      res.status(401).json({ ok: false, error: 'Authentication required to rotate merchant API keys.' });
      return;
    }
    if (!canSeeShop(shopLimitOf(actor), req.params.merchantId)) {
      res.status(403).json({ ok: false, error: 'You can only manage your own shop.' });
      return;
    }
    if (!authorizePermission(actor, 'tenants:manage')) {
      res.status(403).json({
        ok: false,
        error: 'Forbidden: Only Fraud Analysts and Store Managers can manage merchant API keys.',
      });
      return;
    }

    const merchantId = String(req.params.merchantId ?? '');
    const body = req.body as { label?: unknown; oldKeys?: unknown; expiresInDays?: unknown; confirm?: unknown };
    // Cutting off the old keys stops a shop's live traffic, so the caller must confirm it.
    if ((body?.oldKeys === undefined || body.oldKeys === 'revoke_now') && body?.confirm !== true) {
      res.status(400).json({
        ok: false,
        error: 'Replacing the key switches the old key off at once. Confirm this (confirm: true) or choose to keep the old key for 24 hours.',
      });
      return;
    }
    const result = rotateMerchantApiKey(merchantId, {
      label: body?.label,
      oldKeys: body?.oldKeys,
      expiresInDays: body?.expiresInDays,
    });
    if (!result.ok) {
      res.status(result.status).json({ ok: false, error: result.error });
      return;
    }
    auditShop(
      actor,
      'api_key_rotated',
      result.tenant.merchantId,
      `New key ${result.key.keyId} for ${result.tenant.name}; old keys: ${result.oldKeys}${result.affectedKeyIds.length ? ` (${result.affectedKeyIds.join(', ')})` : ''}`
    );

    const { fleet } = listMerchantTenants(fleetFilter(actor));
    res.status(201).json({
      ok: true,
      tenant: result.tenant,
      plaintextKey: result.plaintextKey,
      key: result.key,
      fleet,
    });
  });

  app.post('/api/tenants/:merchantId/load-test', (req: Request, res: Response) => {
    const token = extractBearerToken(req.header('authorization'));
    const actor = authenticateBearerToken(token);
    if (!actor) {
      res.status(401).json({ ok: false, error: 'Authentication required to run tenant scale burst tests.' });
      return;
    }
    if (!canSeeShop(shopLimitOf(actor), req.params.merchantId)) {
      res.status(403).json({ ok: false, error: 'You can only manage your own shop.' });
      return;
    }
    if (!authorizePermission(actor, 'tenants:manage')) {
      res.status(403).json({
        ok: false,
        error: 'Forbidden: Only Fraud Analysts and Store Managers can run tenant burst tests.',
      });
      return;
    }

    const merchantId = String(req.params.merchantId ?? '');
    const body = req.body as { count?: unknown; confirm?: unknown };
    if (body?.confirm !== true) {
      res.status(400).json({ ok: false, error: 'Confirm the test (confirm: true). It runs on a copy of the limits and does not change the shop\'s real numbers.' });
      return;
    }
    const result = runTenantBurstLoadTest(merchantId, body?.count);
    if (!result.ok) {
      res.status(result.status).json({ ok: false, error: result.error });
      return;
    }
    auditShop(actor, 'burst_test_run', merchantId, `Burst test of ${result.result.requestedCalls} calls on ${result.tenant.name} (simulated copy)`);

    const { fleet } = listMerchantTenants(fleetFilter(actor));
    res.json({
      ok: true,
      result: result.result,
      tenant: result.tenant,
      fleet,
    });
  });

  app.post('/api/tenants/:merchantId/reset-counters', (req: Request, res: Response) => {
    const actor = authenticateBearerToken(extractBearerToken(req.header('authorization')));
    if (!actor) {
      res.status(401).json({ ok: false, error: 'Authentication required.' });
      return;
    }
    if (!canSeeShop(shopLimitOf(actor), req.params.merchantId)) {
      res.status(403).json({ ok: false, error: 'You can only manage your own shop.' });
      return;
    }
    if (!authorizePermission(actor, 'tenants:manage')) {
      res.status(403).json({ ok: false, error: 'Forbidden: you cannot reset shop counters.' });
      return;
    }
    if ((req.body as { confirm?: unknown } | undefined)?.confirm !== true) {
      res.status(400).json({ ok: false, error: 'Confirm the reset (confirm: true). Usage numbers for this shop go back to zero.' });
      return;
    }
    const merchantId = String(req.params.merchantId ?? '');
    const result = resetTenantCounters(merchantId);
    if (!result.ok) {
      res.status(result.status).json({ ok: false, error: result.error });
      return;
    }
    auditShop(actor, 'shop_counters_reset', result.tenant.merchantId, `Usage counters reset for ${result.tenant.name}`);
    const { fleet } = listMerchantTenants(fleetFilter(actor));
    res.json({ ok: true, tenant: result.tenant, fleet });
  });

  // =========================================================================
  // SCORING RULES (/api/policy): saved on the server with a history of every change (RULE-01, RULE-03).
  // scope = "global" (default rules) or a shop id (rules for that shop only).
  // =========================================================================
  app.use('/api/policy', express.json({ limit: '128kb' }));
  const policyActor = (req: Request, res: Response, write: boolean): { actor: AuthenticatedUser; scope: string } | null => {
    res.setHeader('Cache-Control', 'no-store');
    const secFetchSite = req.header('sec-fetch-site');
    if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
      res.status(403).json({ ok: false, error: 'Cross-origin access is forbidden.' });
      return null;
    }
    const actor = authenticateBearerToken(extractBearerToken(req.header('authorization')));
    if (!actor) {
      res.status(401).json({ ok: false, error: 'Authentication required.' });
      return null;
    }
    if (!authorizePermission(actor, write ? 'rules:edit' : 'rules:view')) {
      res.status(403).json({ ok: false, error: 'You do not have permission for scoring rules.' });
      return null;
    }
    const raw = String((req.method === 'GET' ? req.query.scope : (req.body as Record<string, unknown> | undefined)?.scope ?? req.query.scope) ?? 'global').trim().toLowerCase() || 'global';
    const unrestricted = isPlatformAdminActor(actor);
    if (raw === 'global') {
      if (write && !unrestricted) {
        res.status(403).json({ ok: false, error: 'Only the platform team can change the default rules. Pick your shop.' });
        return null;
      }
    } else {
      if (!getMerchantTenantById(raw)) {
        res.status(404).json({ ok: false, error: 'Shop not found.' });
        return null;
      }
      if (!unrestricted && (actor.storeId || '').trim().toLowerCase() !== raw) {
        res.status(403).json({ ok: false, error: 'You can only use the rules of your own shop.' });
        return null;
      }
    }
    return { actor, scope: raw };
  };
  const currentPolicyFor = (scope: string): RuleConfig =>
    scope === 'global' ? activePolicy : getMerchantPolicy(scope) ?? activePolicy;
  const applyPolicy = (scope: string, next: RuleConfig) => {
    if (scope === 'global') {
      activePolicy = next;
      syncAbuseAlertRoutingFromPolicy(activePolicy.abuseAlertRouting);
    } else {
      setMerchantPolicy(scope, next);
    }
  };
  const defaultPolicyCopy = (): RuleConfig =>
    sanitizeRuleConfig(JSON.parse(JSON.stringify(DEFAULT_RULE_CONFIG)), DEFAULT_RULE_CONFIG) as RuleConfig;
  const policyAudit = (actor: AuthenticatedUser, scope: string, summary: string) =>
    recordRbacAudit({
      actorUid: actor.uid,
      actorUserId: actor.userId,
      actorRole: actor.role,
      action: 'policy_updated',
      targetId: scope.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 128) || 'global',
      summary: summary.slice(0, 240),
    });
  const whoChanged = (a: AuthenticatedUser) => ({ userId: a.userId, name: a.displayName || a.userId, role: a.role });
  const publicChange = (c: ReturnType<typeof getPolicyChange> & object) => ({
    id: c.id, scope: c.scope, kind: c.kind, at: c.at, by: c.by, note: c.note, changes: c.changes,
  });

  app.get('/api/policy', (req: Request, res: Response) => {
    const ctx = policyActor(req, res, false);
    if (!ctx) return;
    const policy = currentPolicyFor(ctx.scope);
    res.json({
      ok: true,
      scope: ctx.scope,
      policy: { ...policy, conditions: resolveConditions(policy) },
      defaults: { ...DEFAULT_RULE_CONFIG, conditions: DEFAULT_RULE_CONDITIONS },
      is_default: JSON.stringify(policy.conditions ? policy : { ...policy, conditions: DEFAULT_RULE_CONDITIONS }) ===
        JSON.stringify(DEFAULT_RULE_CONFIG),
    });
  });

  app.get('/api/policy/history', (req: Request, res: Response) => {
    const ctx = policyActor(req, res, false);
    if (!ctx) return;
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
    const offset = Math.max(0, Number(req.query.offset) || 0);
    const { items, total } = listPolicyChanges(ctx.scope, limit, offset);
    res.json({ ok: true, scope: ctx.scope, total, items: items.map(publicChange) });
  });

  const savePolicy = (
    req: Request,
    res: Response,
    kind: 'save' | 'reset' | 'restore',
    build: (ctx: { actor: AuthenticatedUser; scope: string }, current: RuleConfig) => RuleConfig | null
  ) => {
    const ctx = policyActor(req, res, true);
    if (!ctx) return;
    const current = currentPolicyFor(ctx.scope);
    let next: RuleConfig | null;
    try {
      next = build(ctx, current);
    } catch (e) {
      if (e instanceof PolicyValidationError) {
        res.status(400).json({ ok: false, error: 'Some rule settings are not valid.', problems: e.problems });
        return;
      }
      throw e;
    }
    if (!next) {
      if (!res.headersSent) res.status(400).json({ ok: false, error: 'Rules payload is not valid.' });
      return;
    }
    const note = typeof (req.body as Record<string, unknown> | undefined)?.note === 'string' ? String((req.body as Record<string, unknown>).note) : '';
    const entry = recordPolicyChange({ scope: ctx.scope, kind, by: whoChanged(ctx.actor), note, before: current, after: next });
    if (!entry) {
      res.json({ ok: true, changed: false, policy: current, message: 'Nothing changed.' });
      return;
    }
    applyPolicy(ctx.scope, next);
    policyAudit(ctx.actor, ctx.scope, `Rules ${kind === 'save' ? 'saved' : kind === 'reset' ? 'reset to defaults' : 'restored'} (${entry.changes.length} setting${entry.changes.length === 1 ? '' : 's'}) for ${ctx.scope}`);
    res.json({ ok: true, changed: true, scope: ctx.scope, policy: next, change: publicChange(entry) });
  };

  app.put('/api/policy', (req: Request, res: Response) => {
    savePolicy(req, res, 'save', (ctx, current) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      if (!body.policy || typeof body.policy !== 'object' || Array.isArray(body.policy)) return null;
      return sanitizeRuleConfig(body.policy, current, true) ?? null;
    });
  });

  app.post('/api/policy/reset', (req: Request, res: Response) => {
    savePolicy(req, res, 'reset', () => defaultPolicyCopy());
  });

  app.post('/api/policy/history/:id/restore', (req: Request, res: Response) => {
    savePolicy(req, res, 'restore', (ctx) => {
      const old = getPolicyChange(String(req.params.id));
      if (!old || old.scope !== ctx.scope) {
        res.status(404).json({ ok: false, error: 'That change was not found for this scope.' });
        return null;
      }
      // Go back to the rules as they were BEFORE that change.
      return sanitizeRuleConfig(old.before, defaultPolicyCopy(), true) ?? null;
    });
  });

  // =========================================================================
  // BILLING (/api/billing): payments are recorded by hand by the Platform Administrator.
  // =========================================================================
  app.use('/api/billing', express.json({ limit: '64kb' }));
  const billingAdmin = (req: Request, res: Response, write: boolean): AuthenticatedUser | null => {
    res.setHeader('Cache-Control', 'no-store');
    const secFetchSite = req.header('sec-fetch-site');
    if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
      res.status(403).json({ ok: false, error: 'Cross-origin billing access is forbidden.' });
      return null;
    }
    const actor = authenticateBearerToken(extractBearerToken(req.header('authorization')));
    if (!actor) {
      res.status(401).json({ ok: false, error: 'Authentication required.' });
      return null;
    }
    const allowed = write ? authorizePermission(actor, 'admin:panel') : isPlatformAdminActor(actor);
    if (!allowed) {
      res.status(403).json({ ok: false, error: 'Only the Platform Administrator can use billing.' });
      return null;
    }
    return actor;
  };

  app.get('/api/billing/summary', (req: Request, res: Response) => {
    if (!billingAdmin(req, res, false)) return;
    const { tenants } = listMerchantTenants();
    res.json({
      ok: true,
      methods: PAYMENT_METHODS,
      currencies: CURRENCIES,
      prices: getPlanPrices(),
      shops: tenants.map((t) => ({
        name: t.name,
        planTier: t.planTier,
        returnsThisMonth: t.metrics.returnsThisMonth,
        monthlyReturnsLimit: t.quota.maxMonthlyReturns,
        ...billingStatusFor(t.merchantId),
      })),
    });
  });

  // The signed-in person's own shop: payment standing, for the banner in the app.
  app.get('/api/billing/my-shop', (req: Request, res: Response) => {
    const actor = authenticateBearerToken(extractBearerToken(req.header('authorization')));
    if (!actor) {
      res.status(401).json({ ok: false, error: 'Authentication required.' });
      return;
    }
    const shopId = (actor.storeId || '').trim().toLowerCase();
    const shop = shopId ? getMerchantTenantById(shopId) : undefined;
    if (!shop) {
      res.json({ ok: true, shop: null });
      return;
    }
    const b = billingStatusFor(shop.merchantId);
    const blockFrom = b.paidUntil
      ? new Date(Date.parse(`${b.paidUntil}T00:00:00Z`) + (1 + billingGraceDays()) * 86_400_000).toISOString().slice(0, 10)
      : null;
    res.json({
      ok: true,
      shop: {
        name: shop.name,
        standing: b.standing,
        paidUntil: b.paidUntil,
        daysLeft: b.daysLeft,
        blocked: b.blocked,
        blockedSince: b.blockedSince,
        blockFrom,
        message: b.blocked ? paymentBlockMessage(shop.name, b.paidUntil) : null,
        adminEmail: VERIFICATION_ADMIN_EMAIL || null,
      },
    });
  });

  app.get('/api/billing/payments', (req: Request, res: Response) => {
    if (!billingAdmin(req, res, false)) return;
    const merchantId = typeof req.query.merchantId === 'string' ? req.query.merchantId.trim().toLowerCase() : undefined;
    res.json({ ok: true, payments: listPaymentsFor(merchantId), planChanges: listPlanChanges(merchantId) });
  });

  app.post('/api/billing/payments', (req: Request, res: Response) => {
    const actor = billingAdmin(req, res, true);
    if (!actor) return;
    const b = (req.body ?? {}) as Record<string, unknown>;
    const merchantId = typeof b.merchantId === 'string' ? b.merchantId.trim().toLowerCase() : '';
    const shop = getMerchantTenantById(merchantId);
    if (!shop) {
      res.status(404).json({ ok: false, error: 'Choose an existing shop.' });
      return;
    }
    const result = recordPayment(
      {
        merchantId,
        amount: b.amount,
        currency: b.currency,
        method: b.method,
        reference: b.reference,
        planTier: b.planTier,
        periodStart: b.periodStart,
        periodEnd: b.periodEnd,
        receivedOn: b.receivedOn,
        note: b.note,
      },
      actor.userId
    );
    if (!result.ok) {
      res.status(result.status).json({ ok: false, error: result.error });
      return;
    }
    const p = result.payment;
    auditShop(actor, 'payment_recorded', merchantId, `Recorded ${p.invoiceNumber}: ${p.amount} ${p.currency} by ${p.method} (ref ${p.reference}) for ${shop.name}, ${p.periodStart} to ${p.periodEnd}`);
    // Optionally move the shop to the plan that was paid for.
    let planApplied = false;
    if (b.applyPlan === true && shop.planTier !== p.planTier) {
      const upd = updateMerchantTenant(merchantId, { planTier: p.planTier }, false);
      if (upd.ok && upd.planChange) {
        recordPlanChange({ merchantId, from: upd.planChange.from, to: upd.planChange.to, changedBy: actor.userId, reason: `Payment ${p.invoiceNumber}`, paymentId: p.paymentId });
        auditShop(actor, 'plan_changed', merchantId, `Plan ${upd.planChange.from} -> ${upd.planChange.to} (payment ${p.invoiceNumber})`);
        planApplied = true;
      }
    }
    res.status(201).json({
      ok: true,
      payment: p,
      planApplied,
      warning: p.matchesPlanPrice ? null : `The amount is not the ${p.planTier} price (${getPlanPrices()[p.planTier]} USD). It was recorded as entered.`,
    });
  });

  app.post('/api/billing/payments/:paymentId/void', (req: Request, res: Response) => {
    const actor = billingAdmin(req, res, true);
    if (!actor) return;
    const result = voidPayment(String(req.params.paymentId ?? ''), (req.body as { reason?: unknown } | undefined)?.reason, actor.userId);
    if (!result.ok) {
      res.status(result.status).json({ ok: false, error: result.error });
      return;
    }
    auditShop(actor, 'payment_voided', result.payment.merchantId, `Voided ${result.payment.invoiceNumber}: ${result.payment.voidReason}`);
    res.json({ ok: true, payment: result.payment });
  });

  app.put('/api/billing/prices', (req: Request, res: Response) => {
    const actor = billingAdmin(req, res, true);
    if (!actor) return;
    const result = setPlanPrices(req.body);
    if (!result.ok) {
      res.status(400).json(result);
      return;
    }
    auditShop(actor, 'billing_prices_updated', 'plan_prices', `Plan prices: ${JSON.stringify(result.prices)}`);
    res.json({ ok: true, prices: result.prices });
  });

  // ---- Connections: where alerts and changed decisions are sent (Platform Administrator only)
  app.use('/api/admin/connections', express.json({ limit: '256kb' }));
  const connectionsView = () => {
    const st = getOutboundSettings();
    return {
      ...st,
      env_fallback: {
        alert_webhook: Boolean((process.env.ALERT_WEBHOOK_URL ?? '').trim()),
        returns_callback: Boolean((process.env.RETURNS_PLATFORM_CALLBACK_URL ?? '').trim()),
      },
      signed_with_webhook_secret: Boolean(getConfiguredSecret('RMS_WEBHOOK_SECRET')),
    };
  };
  app.get('/api/admin/connections', (req: Request, res: Response) => {
    if (!billingAdmin(req, res, false)) return;
    res.json({ ok: true, connections: connectionsView() });
  });
  app.put('/api/admin/connections', (req: Request, res: Response) => {
    const actor = billingAdmin(req, res, true);
    if (!actor || !isPlatformAdminActor(actor)) {
      if (actor) res.status(403).json({ ok: false, error: 'Only the Platform Administrator can change connections.' });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const result = updateOutboundSettings(
      { alertWebhookUrl: body.alertWebhookUrl, returnsCallbackUrl: body.returnsCallbackUrl, shopCallbackUrls: body.shopCallbackUrls },
      actor.userId
    );
    if (!result.ok) {
      res.status(400).json(result);
      return;
    }
    recordRbacAudit({
      actorUid: actor.uid,
      actorUserId: actor.userId,
      actorRole: actor.role,
      action: 'connections_updated',
      targetId: 'connections',
      summary: `Connections updated: alert webhook ${result.settings.alertWebhookUrl ? 'set' : 'not set'}, default returns platform ${result.settings.returnsCallbackUrl ? 'set' : 'not set'}, ${Object.keys(result.settings.shopCallbackUrls).length} shop URL(s)`,
    });
    res.json({ ok: true, connections: connectionsView() });
  });
  // Sends one test message so the administrator can see the connection works.
  app.post('/api/admin/connections/test', async (req: Request, res: Response) => {
    const actor = billingAdmin(req, res, true);
    if (!actor || !isPlatformAdminActor(actor)) {
      if (actor) res.status(403).json({ ok: false, error: 'Only the Platform Administrator can test connections.' });
      return;
    }
    const body = (req.body ?? {}) as { target?: unknown; merchantId?: unknown };
    const target = body.target === 'alert' ? 'alert' : body.target === 'returns_platform' ? 'returns_platform' : null;
    if (!target) {
      res.status(400).json({ ok: false, error: 'target must be "alert" or "returns_platform".' });
      return;
    }
    const merchantId = typeof body.merchantId === 'string' ? body.merchantId.trim().toLowerCase().slice(0, 80) : '';
    const url = target === 'alert' ? alertWebhookUrl() : returnsCallbackUrlFor(merchantId || null);
    if (!url) {
      res.status(400).json({ ok: false, error: 'No URL is set for this connection yet. Save one first.' });
      return;
    }
    const check = validateWebhookUrl(url);
    if (!check.ok) {
      res.status(400).json({ ok: false, error: check.error });
      return;
    }
    try {
      await assertPublicHostResolution(check.url);
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'The URL does not point to a public address.' });
      return;
    }
    const payload =
      target === 'alert'
        ? JSON.stringify({ text: `[Returns Fraud Agent] test: alert connection checked by ${actor.userId}` })
        : JSON.stringify({ event: 'connection.test', merchant_id: merchantId || null, sent_by: actor.userId, sent_at: new Date().toISOString() });
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const secret = getConfiguredSecret('RMS_WEBHOOK_SECRET');
    if (target === 'returns_platform' && secret) Object.assign(headers, signWebhook(secret, payload).headers);
    try {
      const r = await fetch(check.url, { method: 'POST', headers, body: payload, redirect: 'manual', signal: AbortSignal.timeout(8000) });
      res.json({ ok: r.ok, status: r.status, message: r.ok ? `Delivered (HTTP ${r.status}).` : `The other side answered HTTP ${r.status}.` });
    } catch (err) {
      res.json({ ok: false, status: 0, message: `Could not reach it: ${err instanceof Error ? err.message : 'network error'}` });
    }
  });

  // =========================================================================
  // SAME-ORIGIN OPERATOR CONSOLE PROXY (/api/console/*)
  // Keeps FRAUD_AGENT_API_KEY and RMS_WEBHOOK_SECRET strictly server-side
  // while letting the built-in Event Hub, REST Explorer, and Webhook Tester
  // exercise the real /api/v1/* endpoints.
  // =========================================================================
  // ---- PRIVACY-01: erase one customer's personal data (GDPR / CCPA requests). Platform Administrator only.
  // POST { email, shopId?, dryRun } first shows what would change; then { email, shopId?, confirm: <email again> }.
  // Names, emails, phone, address, device and customer IDs are replaced; numbers, reasons and decisions stay.
  app.post('/api/admin/customer-erase', express.json({ limit: '8kb' }), async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const secFetchSite = req.header('sec-fetch-site');
    if ((secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') || req.header('x-requested-with') !== 'ReturnsFraudConsole') {
      res.status(403).json({ ok: false, error: 'Cross-origin request is forbidden.' });
      return;
    }
    const actor = authenticateBearerToken(extractBearerToken(req.header('authorization')));
    if (!actor) {
      res.status(401).json({ ok: false, error: 'Authentication required.' });
      return;
    }
    if (!isPlatformAdminActor(actor) || !authorizePermission(actor, 'admin:panel')) {
      res.status(403).json({ ok: false, error: 'Only the Platform Administrator can erase customer data.' });
      return;
    }
    const body = (req.body ?? {}) as { email?: unknown; shopId?: unknown; dryRun?: unknown; confirm?: unknown };
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    if (!email || email.length > 254 || !ERASE_EMAIL_REGEX.test(email) || email.endsWith('@erased.invalid')) {
      res.status(400).json({ ok: false, error: "Enter the customer's email address." });
      return;
    }
    const shopRaw = typeof body.shopId === 'string' ? body.shopId.trim().toLowerCase() : '';
    if (shopRaw && !MERCHANT_ID_REGEX.test(shopRaw)) {
      res.status(400).json({ ok: false, error: 'That is not a valid shop ID.' });
      return;
    }
    const dryRun = body.dryRun === true;
    if (!dryRun && (typeof body.confirm !== 'string' || body.confirm.trim().toLowerCase() !== email)) {
      res.status(400).json({ ok: false, error: 'Type the email address again to confirm. Erasing cannot be undone.' });
      return;
    }
    const rl = checkAuthRateLimit(`customer_erase:${actor.uid}`);
    if (!rl.allowed) {
      res.setHeader('Retry-After', String(rl.retryAfterSeconds));
      res.status(429).json({ ok: false, error: `Too many requests. Try again in ${rl.retryAfterSeconds}s.` });
      return;
    }
    const target: EraseTarget = { email, shop: shopRaw || null };
    const reference = pseudonymFor(target, target.shop);
    const found: Record<string, number> = {};
    const add = (name: string, n = 1) => {
      found[name] = (found[name] ?? 0) + n;
    };
    try {
      // 1. What the app holds in memory (changed first, so nothing old is written back to the database).
      const lists: Array<[string, Iterable<object>]> = [
        ['decisions', decisionLedger],
        ['events', new Set<object>([...eventStreamLog, ...seenEventIds.values()])],
        ['webhook_logs', webhookLogs],
        ['notes', collaborativeNotes],
        ['alerts', routedAlertRecordsForErase()],
        ['alert_deliveries', alertDeliveryRecordsForErase()],
        ['blocked_requests', violationRecordsForErase()],
        ['warehouse_updates', warehouseRecordsForErase()],
      ];
      const memory: Record<string, number> = {};
      for (const [name, list] of lists) {
        for (const rec of list) {
          if (!recordMatches(rec, target)) continue;
          memory[name] = (memory[name] ?? 0) + 1;
          if (!dryRun) eraseInRecord(rec, target);
        }
      }
      for (const w of workspaceItems.values()) {
        if (!recordMatches(w.data, target)) continue;
        memory.saved_items = (memory.saved_items ?? 0) + 1;
        if (!dryRun) eraseInRecord(w.data, target);
      }
      for (const [key, requests] of Array.from(customerEventHistory)) {
        const keyShop = key.split('|')[0] || null;
        if (target.shop && keyShop !== target.shop) continue;
        if (!key.toLowerCase().includes(email) && !recordMentions(requests, email)) continue;
        memory.customer_history = (memory.customer_history ?? 0) + 1;
        if (dryRun) continue;
        for (const r of requests) eraseInRecord(r, target);
        const pseudoEmail = `${pseudonymFor(target, keyShop)}@erased.invalid`;
        customerEventHistory.delete(key);
        customerEventHistory.set(key.toLowerCase().split(email).join(pseudoEmail), requests);
      }
      for (const [k, v] of Array.from(idempotencyCache)) {
        if (!recordMentions(v, email)) continue;
        memory.retry_answers = (memory.retry_answers ?? 0) + 1;
        if (!dryRun) idempotencyCache.delete(k);
      }

      // 2. The database (all saved history, including records no longer in memory).
      if (isDatabaseEnabled()) {
        if (!dryRun) await flushDatabase();
        const pool = getPool();
        const pattern = `%${email.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
        const tables: Array<[string, string]> = [
          ['decisions', 'data'],
          ['return_events', 'data'],
          ['webhook_logs', 'data'],
          ['return_notes', 'data'],
          ['workspace_items', 'data'],
          ['customer_history', 'data'],
          ['routed_alerts', 'data'],
          ['alert_deliveries', 'data'],
          ['sandbox_violations', 'data'],
          ['warehouse_updates', 'data'],
          ['evidence_images', 'meta'],
        ];
        for (const [table, col] of tables) {
          const r = await pool.query(`SELECT id, ${col} AS v FROM ${table} WHERE id ILIKE $1 OR ${col}::text ILIKE $1`, [pattern]);
          for (const row of r.rows as { id: string; v: unknown }[]) {
            const v = row.v;
            const idHit = row.id.toLowerCase().includes(email);
            if (!recordMatches(v, target) && !(idHit && (!target.shop || row.id.toLowerCase().startsWith(`${target.shop}|`)))) continue;
            add(table);
            if (dryRun) continue;
            eraseInRecord(v, target);
            const newId = idHit
              ? row.id.toLowerCase().split(email).join(`${pseudonymFor(target, row.id.split('|')[0] || null)}@erased.invalid`)
              : row.id;
            if (newId !== row.id) {
              await pool.query(`DELETE FROM ${table} WHERE id = $1`, [newId]);
              await pool.query(`UPDATE ${table} SET id = $3, ${col} = $2::jsonb WHERE id = $1`, [row.id, JSON.stringify(v), newId]);
            } else {
              await pool.query(`UPDATE ${table} SET ${col} = $2::jsonb WHERE id = $1`, [row.id, JSON.stringify(v)]);
            }
          }
        }
        const idem = await pool.query(
          dryRun ? 'SELECT count(*)::int AS n FROM idempotency_keys WHERE data::text ILIKE $1' : 'DELETE FROM idempotency_keys WHERE data::text ILIKE $1',
          [pattern]
        );
        const idemCount = dryRun ? Number((idem.rows[0] as { n: number } | undefined)?.n ?? 0) : idem.rowCount ?? 0;
        if (idemCount > 0) add('retry_answers', idemCount);
      } else {
        Object.assign(found, memory);
      }
      const total = Object.values(found).reduce((a, b) => a + b, 0);
      if (!dryRun) {
        recordRbacAudit({
          actorUid: actor.uid,
          actorUserId: actor.userId,
          actorRole: actor.role,
          action: 'customer_data_erased',
          targetId: reference,
          // The audit keeps only the stand-in reference, never the email that was erased.
          summary: `Erased the personal data of customer ${reference} (${target.shop ?? 'all shops'}): ${total} stored records changed`,
        });
      }
      res.json({ ok: true, dry_run: dryRun, reference, shop: target.shop, found, total });
    } catch (err) {
      log.error('customer_erase_failed', { error: err instanceof Error ? err.message : String(err) });
      res.status(500).json({ ok: false, error: 'The erase did not finish. Nothing was reported as erased; try again.' });
    }
  });

  app.use('/api/console', express.json({ limit: '2mb' }));

  app.use('/api/console', (req: Request, res: Response, next: NextFunction) => {
    const host = (req.header('x-forwarded-host') || req.header('host') || '').toLowerCase();
    const origin = req.header('origin');
    const secFetchSite = req.header('sec-fetch-site');

    // Block cross-site browser requests (CSRF defense)
    if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
      res.status(403).json({ error: 'Cross-origin console access is forbidden.' });
      return;
    }
    if (origin && host) {
      try {
        const originHost = new URL(origin).host.toLowerCase();
        if (originHost !== host) {
          res.status(403).json({ error: 'Origin mismatch on console route.' });
          return;
        }
      } catch {
        res.status(403).json({ error: 'Invalid Origin header.' });
        return;
      }
    }
    if (req.method !== 'GET' && req.header('x-requested-with') !== 'ReturnsFraudConsole') {
      res.status(403).json({ error: 'Missing required console request header.' });
      return;
    }
    next();
  });

  // Which permission a console call needs. 'any' = any signed-in user, 'blocked' = never from the console.
  function consolePermissionFor(
    method: string,
    fullPath: string,
    isMerchantAccount: boolean
  ): 'any' | 'blocked' | RbacPermission[] {
    const path = fullPath.split('?')[0].replace(/^\/api\/v1/, '') || '/';
    if (method === 'DELETE' && path === '/decisions') return 'blocked';
    if (isMerchantAccount) {
      // Merchant users: their own decisions, health, and scoring a return. Nothing else.
      if (method === 'GET' && (path === '/health' || path === '/openapi.json')) return 'any';
      if (method === 'GET' && (path === '/decisions' || /^\/decisions\/[^/]+$/.test(path))) {
        return ['queue:view', 'audit_logs:view'];
      }
      if (method === 'POST' && path === '/returns/score') return ['evaluator:view'];
      return 'blocked';
    }
    if (method === 'GET') {
      if (path === '/health' || path === '/openapi.json') return 'any';
      if (path === '/decisions' || path.startsWith('/decisions/')) return ['queue:view', 'audit_logs:view', 'rest_api:access'];
      if (path.startsWith('/events') || path === '/systems' || path.startsWith('/warehouse')) return ['events_hub:view', 'rest_api:access'];
      if (path === '/policy' || path === '/signals') return ['rules:view', 'queue:view', 'evaluator:view', 'rest_api:access'];
      if (path.startsWith('/alerts') || path.startsWith('/webhooks')) {
        return ['rules:view', 'abuse_refund:view', 'integration:manage', 'rest_api:access', 'events_hub:view'];
      }
      return ['rest_api:access', 'admin:panel'];
    }
    if (method === 'POST' && path === '/returns/score') return ['evaluator:view'];
    if (path.startsWith('/policy') || path.startsWith('/alerts')) return ['rules:edit'];
    if (path === '/returns/batch') return ['batch:execute'];
    if (path.startsWith('/events') || path.startsWith('/warehouse')) return ['events_hub:ingest'];
    if (path.startsWith('/webhooks')) return ['integration:manage', 'events_hub:ingest'];
    return ['admin:panel']; // sandbox rules, rate limits and anything else: administrator only
  }

  // Helper that forwards a verified console request internally to /api/v1/* with server-side secrets
  async function proxyToLocalV1(params: {
    method: string;
    v1Path: string;
    body?: unknown;
    idempotencyKey?: string;
    sourceHeader?: string;
    operatorToken?: string | null;
    merchantId?: string | null;
  }): Promise<{
    status: number;
    headers: Record<string, string | null>;
    body: unknown;
  }> {
    const rawBody =
      params.body !== undefined && params.method !== 'GET' && params.method !== 'DELETE'
        ? JSON.stringify(params.body)
        : undefined;

    const headers: Record<string, string> = {
      Accept: 'application/json',
      'X-RMS-Source': params.sourceHeader || 'operator-console',
    };
    if (rawBody !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    if (params.idempotencyKey) {
      headers['Idempotency-Key'] = params.idempotencyKey;
    }
    if (params.operatorToken) {
      headers['X-Operator-Token'] = params.operatorToken;
    }
    if (params.merchantId) {
      headers['X-Merchant-Id'] = params.merchantId;
    }
    // API-02: calls from the API explorer are trial data. Only the Batch screen's real save is live.
    if (params.sourceHeader !== 'batch-console') {
      headers['X-Test-Data'] = 'true';
    }

    const apiKey = getConfiguredSecret('FRAUD_AGENT_API_KEY');
    if (apiKey) {
      headers['Authorization'] = `Bearer ${apiKey}`;
    }

    const webhookSecret = getConfiguredSecret('RMS_WEBHOOK_SECRET');
    if (
      webhookSecret &&
      rawBody !== undefined &&
      (params.v1Path.startsWith('/api/v1/webhooks/rms') || params.v1Path.startsWith('/api/v1/events'))
    ) {
      Object.assign(headers, signWebhook(webhookSecret, rawBody).headers);
    }

    const resp = await fetch(`http://127.0.0.1:${port}${params.v1Path}`, {
      method: params.method,
      headers,
      body: rawBody,
      // Never follow a redirect: this call carries the master key and must stay on this machine.
      redirect: 'manual',
    });
    const json = await resp.json().catch(() => ({ error: 'Non-JSON response received.' }));
    return {
      status: resp.status,
      headers: {
        'x-request-id': resp.headers.get('x-request-id'),
        'x-ratelimit-remaining': resp.headers.get('x-ratelimit-remaining'),
        'x-ratelimit-limit': resp.headers.get('x-ratelimit-limit'),
        'x-ratelimit-reset': resp.headers.get('x-ratelimit-reset'),
        'x-ratelimit-policy': resp.headers.get('x-ratelimit-policy'),
        'retry-after': resp.headers.get('retry-after'),
        'x-idempotency-replayed': resp.headers.get('x-idempotency-replayed'),
      },
      body: json,
    };
  }

  // Console SSE Stream (same-origin browser EventSource)
  // The live stream is opened by the browser's EventSource, which cannot send an
  // Authorization header. So a signed-in person first asks for a one-time ticket (valid
  // 60 seconds, bound to one session), then opens the stream with that ticket.
  const streamTickets = new Map<string, { expiresAtMs: number; shopLimit: ShopLimit }>();
  app.post('/api/console/events/ticket', (req: Request, res: Response) => {
    if (req.header('x-requested-with') !== 'ReturnsFraudConsole') {
      res.status(403).json({ ok: false, error: 'Missing required X-Requested-With header.' });
      return;
    }
    const actor = authenticateBearerToken(extractBearerToken(req.header('authorization')));
    // The stream carries every shop's returns, so only operational staff may open it (not merchant accounts).
    if (
      !actor ||
      !isExemptOperationalRole(actor.role) ||
      !(authorizePermission(actor, 'queue:view') || authorizePermission(actor, 'events_hub:view'))
    ) {
      res.status(actor ? 403 : 401).json({ ok: false, error: 'Sign in with access to the queue or Event Hub.' });
      return;
    }
    const now = Date.now();
    for (const [t, v] of streamTickets) if (v.expiresAtMs <= now) streamTickets.delete(t);
    if (streamTickets.size > 1000) {
      res.status(429).json({ ok: false, error: 'Too many pending stream requests.' });
      return;
    }
    const ticket = crypto.randomBytes(24).toString('base64url');
    streamTickets.set(ticket, { expiresAtMs: now + 60_000, shopLimit: shopLimitOf(actor) });
    res.json({ ok: true, ticket, expiresInSec: 60 });
  });

  app.get('/api/console/events/stream', (req: Request, res: Response) => {
    const ticket = typeof req.query.ticket === 'string' ? req.query.ticket : '';
    const found = ticket ? streamTickets.get(ticket) : undefined;
    if (ticket) streamTickets.delete(ticket);
    if (!found || found.expiresAtMs <= Date.now()) {
      res.status(401).json({ ok: false, error: 'A valid stream ticket is required.' });
      return;
    }
    if (sseClients.size >= MAX_SSE_CLIENTS) {
      res.status(503).json({ error: 'Maximum live stream subscribers reached.' });
      return;
    }
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    sseShopLimits.set(res, found.shopLimit);
    sseClients.add(res);
    res.write(
      `event: init\ndata: ${JSON.stringify({
        events: eventsFor(found.shopLimit).slice(0, 50),
        systems: buildSystemStats(found.shopLimit),
      })}\n\n`
    );

    const heartbeat = setInterval(() => {
      try {
        res.write(': keep-alive\n\n');
      } catch {
        clearInterval(heartbeat);
        sseClients.delete(res);
      }
    }, 25_000);

    req.on('close', () => {
      clearInterval(heartbeat);
      sseClients.delete(res);
    });
  });

  // Console Interactive REST Explorer Proxy (strictly locked to local /api/v1/*)
  app.post('/api/console/try', async (req: Request, res: Response) => {
    try {
      const payload = req.body as {
        method?: unknown;
        path?: unknown;
        body?: unknown;
        idempotencyKey?: unknown;
        sourceHeader?: unknown;
      };
      const method = typeof payload?.method === 'string' ? payload.method.toUpperCase() : 'GET';
      if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
        res.status(400).json({ error: 'Unsupported HTTP method.' });
        return;
      }
      const targetPath = typeof payload?.path === 'string' ? payload.path.trim() : '';
      if (
        !targetPath.startsWith('/api/v1/') ||
        targetPath.includes('..') ||
        targetPath.includes('://') ||
        !/^\/api\/v1\/[a-zA-Z0-9/_?&=%.-]+$/.test(targetPath)
      ) {
        res.status(400).json({ error: 'Console proxy only permits valid /api/v1/* paths.' });
        return;
      }

      // Every console call needs a signed-in user. What they may do depends on the permissions of their role.
      const rbacToken = extractBearerToken(req.header('authorization'));
      if (!rbacToken) {
        res.status(401).json({ error: 'Sign in to use the API console.' });
        return;
      }
      const pendingUser = authenticateBearerToken(rbacToken, { allowPendingMfa: true });
      if (!pendingUser) {
        res.status(401).json({ error: 'Session expired. Please sign in again.' });
        return;
      }
      const consoleUser = authenticateBearerToken(rbacToken);
      if (!consoleUser) {
        res.status(403).json({
          error: 'MFA verification is required before using the API console.',
          mfa_required: true,
        });
        return;
      }
      const rule = consolePermissionFor(method, targetPath, !isExemptOperationalRole(consoleUser.role));
      if (rule === 'blocked') {
        res.status(403).json({ error: 'This action is not allowed from the console.' });
        return;
      }
      if (rule !== 'any' && !rule.some((perm) => authorizePermission(consoleUser, perm))) {
        res.status(403).json({
          error: 'Forbidden: your role does not have permission for this action.',
        });
        return;
      }
      const authenticatedOperatorToken: string | null = rbacToken;
      // Everyone except the administrator is pinned to their own shop. With no shop they see nothing.
      let consoleMerchantId: string | null = null;
      const consoleLimit = shopLimitOf(consoleUser);
      if (consoleLimit !== null) {
        const consolePath = targetPath.split('?')[0].replace(/^\/api\/v1/, '');
        const reads = method === 'GET';
        // Alerts, delivery logs and test controls hold data of every shop.
        if (/^\/(alerts|webhooks\/logs|sandbox-rules|rate-limit)(\/|$)/.test(consolePath) && !(reads && /^\/(sandbox-rules|rate-limit)$/.test(consolePath))) {
          res.status(403).json({ error: 'Alerts and delivery logs cover all shops, so only the administrator can open them.' });
          return;
        }
        consoleMerchantId = consoleLimit || null;
        if (!consoleMerchantId || !getMerchantTenantById(consoleMerchantId)) {
          res.status(403).json({ error: 'No shop is assigned to your account yet. Ask the administrator.' });
          return;
        }
      }

      const result = await proxyToLocalV1({
        method,
        v1Path: targetPath,
        body: payload.body,
        idempotencyKey:
          typeof payload.idempotencyKey === 'string' && payload.idempotencyKey.trim()
            ? payload.idempotencyKey.trim().slice(0, 128)
            : undefined,
        sourceHeader:
          typeof payload.sourceHeader === 'string' && payload.sourceHeader.trim()
            ? payload.sourceHeader.trim().slice(0, 60)
            : 'api-explorer',
        operatorToken: authenticatedOperatorToken,
        merchantId: consoleMerchantId,
      });

      if (result.headers['x-request-id']) {
        res.setHeader('X-Request-Id', result.headers['x-request-id']);
      }
      if (result.headers['x-ratelimit-remaining']) {
        res.setHeader('X-RateLimit-Remaining', result.headers['x-ratelimit-remaining']);
      }
      if (result.headers['x-ratelimit-limit']) {
        res.setHeader('X-RateLimit-Limit', result.headers['x-ratelimit-limit']);
      }
      if (result.headers['x-ratelimit-reset']) {
        res.setHeader('X-RateLimit-Reset', result.headers['x-ratelimit-reset']);
      }
      if (result.headers['x-ratelimit-policy']) {
        res.setHeader('X-RateLimit-Policy', result.headers['x-ratelimit-policy']);
      }
      if (result.headers['retry-after']) {
        res.setHeader('Retry-After', result.headers['retry-after']);
      }
      if (result.headers['x-idempotency-replayed']) {
        res.setHeader('X-Idempotency-Replayed', result.headers['x-idempotency-replayed']);
      }
      res.status(result.status).json(result.body);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Console proxy request failed.',
      });
    }
  });

  // Larger JSON body limit + CSRF, RBAC, and per-IP rate limiting strictly for AI image generation
  const IMAGE_RATE_WINDOW_MS = 60_000;
  const IMAGE_RATE_MAX_REQUESTS = 15;
  const imageRateBuckets = new Map<string, number[]>();

  app.use('/api/images', express.json({ limit: '15mb' }));
  app.use('/api/images', (req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'no-store');
    const host = (req.header('x-forwarded-host') || req.header('host') || '').toLowerCase();
    const origin = req.header('origin');
    const secFetchSite = req.header('sec-fetch-site');

    if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
      res.status(403).json({ error: 'Cross-origin AI image studio access is forbidden.' });
      return;
    }
    if (origin && host) {
      try {
        const originHost = new URL(origin).host.toLowerCase();
        if (originHost !== host) {
          res.status(403).json({ error: 'Origin mismatch on AI image studio route.' });
          return;
        }
      } catch {
        res.status(403).json({ error: 'Invalid Origin header.' });
        return;
      }
    }
    if (req.method !== 'GET' && req.header('x-requested-with') !== 'ReturnsFraudConsole') {
      res.status(403).json({ error: 'Missing required console request header.' });
      return;
    }

    // Enforce Platform Administrator-only access on AI image studio mutations
    const rbacToken = extractBearerToken(req.header('authorization'));
    if (req.method !== 'GET') {
      if (!rbacToken) {
        res.status(401).json({
          error: 'Platform Administrator authentication is required to generate or edit evidence visuals.',
        });
        return;
      }
      const actor = authenticateBearerToken(rbacToken);
      if (!actor) {
        res.status(401).json({ error: 'Session expired. Please sign in again.' });
        return;
      }
      if (!authorizePermission(actor, 'images:use')) {
        res.status(403).json({
          error: 'Forbidden: Only the Platform Administrator can generate or edit images.',
        });
        return;
      }
    }

    // Sliding-window rate limit per client IP to block automated prompt probing & quota drain
    const ip = getClientIp(req);
    const now = Date.now();
    const timestamps = (imageRateBuckets.get(ip) ?? []).filter(
      (ts) => now - ts < IMAGE_RATE_WINDOW_MS
    );
    if (timestamps.length >= IMAGE_RATE_MAX_REQUESTS) {
      const oldest = timestamps[0] ?? now;
      const retryAfter = Math.max(1, Math.ceil((IMAGE_RATE_WINDOW_MS - (now - oldest)) / 1000));
      res.setHeader('Retry-After', String(retryAfter));
      res.status(429).json({
        error: `Image generation rate limit exceeded (${IMAGE_RATE_MAX_REQUESTS} req/min). Retry in ${retryAfter}s.`,
      });
      return;
    }
    timestamps.push(now);
    imageRateBuckets.set(ip, timestamps);
    if (imageRateBuckets.size > 500) {
      const oldestKey = imageRateBuckets.keys().next().value;
      if (oldestKey) imageRateBuckets.delete(oldestKey);
    }

    next();
  });

  // =========================================================================
  // REST API v1 ROUTES
  // =========================================================================

  // Shop API keys may only send returns/events and read their own decisions. Everything else
  // (policy, alerts, rules, rate limits, logs, deleting data) needs the platform API key.
  const SHOP_KEY_ALLOWED = new Set([
    'POST /returns/score',
    'POST /returns/batch',
    'POST /events',
    'POST /events/batch',
    'POST /webhooks/rms',
    'GET /health',
    'GET /openapi.json',
    'GET /decisions',
    'POST /warehouse/stock-updates',
    'GET /warehouse/stock-updates',
  ]);
  app.use('/api/v1', (req: ApiRequest, res: Response, next: NextFunction) => {
    if (!req.tenantKeyId) {
      next();
      return;
    }
    const route = `${req.method} ${req.path.replace(/\/+$/, '')}`;
    if (SHOP_KEY_ALLOWED.has(route) || /^GET \/decisions\/[^/]+$/.test(route)) {
      next();
      return;
    }
    sendApiError(req, res, 403, 'FORBIDDEN', 'This route is not available to a shop API key. Use the platform key.');
  });

  // API-04: changing the fraud rules, the rate limit, or deleting history needs the signed-in Platform
  // Administrator (with the 6-digit code). The master API key only sends returns. Every attempt is logged.
  const ADMIN_ONLY_API = new Set([
    'PUT /policy',
    'POST /policy/reset',
    'DELETE /events',
    'DELETE /decisions',
    'PUT /rate-limit',
    'POST /rate-limit/reset',
    'PUT /sandbox-rules',
    'GET /health/details',
  ]);
  app.use('/api/v1', (req: ApiRequest, res: Response, next: NextFunction) => {
    const route = `${req.method} ${req.path.replace(/\/+$/, '')}`;
    if (ADMIN_ONLY_API.has(route)) {
      const who = req.operatorId ?? req.merchantId ?? 'api_key';
      if (!req.operatorAdmin) {
        recordRbacAudit({
          actorUid: 'api',
          actorUserId: who,
          actorRole: 'merchant_user',
          action: 'scope_denied',
          targetId: route.slice(0, 120),
          summary: `Refused ${route}: Platform Administrator sign-in with the 6-digit code is required (caller: ${who}).`,
        });
        sendApiError(req, res, 403, 'ADMIN_SIGNIN_REQUIRED', 'This action needs the Platform Administrator signed in with the 6-digit code. The API key alone is not enough.');
        return;
      }
      if (route !== 'GET /health/details') {
        recordRbacAudit({
          actorUid: 'api',
          actorUserId: who,
          actorRole: 'store_manager',
          action: 'api_admin_action',
          targetId: route.slice(0, 120),
          summary: `Administrator ${who} ran ${route} through the API.`,
        });
      }
    }
    // Trial data (console) is tracked through the whole request, so the ledger can mark it as test.
    requestContext.run({ isTest: Boolean(req.isTestData) }, next);
  });

  // Discovery: Health & Runtime Capabilities.
  // API-10: the public answer says only that the service is up. Details are in /health/details (administrator only).
  app.get('/api/v1/health', (_req: ApiRequest, res: Response) => {
    res.json({ status: 'ok' });
  });

  app.get('/api/v1/health/details', (req: ApiRequest, res: Response) => {
    const apiKeyConfigured = Boolean(getConfiguredSecret('FRAUD_AGENT_API_KEY'));
    const baseUrl = resolveBaseUrl(req);
    const rlCfg = getActiveRateLimitConfig();
    const requestsPerMinute = Math.round((rlCfg.requests_per_window / rlCfg.window_seconds) * 60);
    res.json({
      status: 'ok',
      service: 'returns-fraud-agent',
      version: API_VERSION,
      base_url: `${baseUrl}/api/v1`,
      openapi_url: `${baseUrl}/api/v1/openapi.json`,
      auth_mode: apiKeyConfigured ? 'api_key_required' : 'restricted_sandbox',
      mfa_enforced: true,
      sandbox_rules_enforced: true,
      sandbox_rules: getActiveSandboxRules(),
      webhook_signature_enforced: Boolean(getConfiguredSecret('RMS_WEBHOOK_SECRET')),
      rate_limit: {
        enabled: rlCfg.enabled,
        requests_per_minute: requestsPerMinute,
        requests_per_window: rlCfg.requests_per_window,
        window_seconds: rlCfg.window_seconds,
        burst_capacity: rlCfg.burst_capacity,
        key_scope: rlCfg.key_scope,
      },
      active_policy_summary: {
        manual_review_threshold: activePolicy.manualReviewThreshold,
        deny_threshold: activePolicy.denyThreshold,
        total_signals: Object.keys(SIGNAL_METADATA).length,
      },
      ledger_count: decisionLedger.length,
      events_ingested: eventStreamLog.length,
      registered_systems: REGISTERED_SOURCE_SYSTEMS.length,
      endpoints: [
        'GET /api/v1/health',
        'GET /api/v1/openapi.json',
        'GET /api/v1/sandbox-rules',
        'PUT /api/v1/sandbox-rules',
        'GET /api/v1/rate-limit',
        'PUT /api/v1/rate-limit',
        'POST /api/v1/rate-limit/reset',
        'GET /api/v1/systems',
        'POST /api/v1/events',
        'POST /api/v1/events/batch',
        'GET /api/v1/events',
        'GET /api/v1/events/stream',
        'DELETE /api/v1/events',
        'GET /api/v1/signals',
        'GET /api/v1/policy',
        'PUT /api/v1/policy',
        'POST /api/v1/policy/reset',
        'POST /api/v1/returns/score',
        'POST /api/v1/returns/batch',
        'GET /api/v1/decisions',
        'GET /api/v1/decisions/:id',
        'DELETE /api/v1/decisions',
        'POST /api/v1/webhooks/rms',
        'GET /api/v1/webhooks/logs',
        'DELETE /api/v1/webhooks/logs',
        'GET /api/v1/alerts/webhooks',
        'POST /api/v1/alerts/webhooks',
        'PATCH /api/v1/alerts/webhooks/:id',
        'DELETE /api/v1/alerts/webhooks/:id',
        'POST /api/v1/alerts/webhooks/:id/test',
        'DELETE /api/v1/alerts/deliveries',
        'GET /api/v1/alerts/abuse-routing',
        'PUT /api/v1/alerts/abuse-routing',
        'POST /api/v1/alerts/abuse-routing/test',
        'PATCH /api/v1/alerts/abuse-routing/alerts/:id',
        'DELETE /api/v1/alerts/abuse-routing/alerts',
      ],
    });
  });

  // =========================================================================
  // SANDBOX RULES CONTROL PLANE (MFA-Verified Fraud Analysts Only for PUT)
  // =========================================================================
  app.get('/api/v1/sandbox-rules', (_req: ApiRequest, res: Response) => {
    res.json({
      ok: true,
      mfa_enforced: true,
      ...getSandboxRulesSummary(),
    });
  });

  app.put('/api/v1/sandbox-rules', (req: ApiRequest, res: Response) => {
    const token =
      extractBearerToken(req.header('x-operator-token') || undefined) ||
      (req.header('x-operator-token') || '').trim() ||
      extractBearerToken(req.header('authorization'));
    const actor = authenticateBearerToken(token);
    if (!actor || !isMfaVerifiedActor(actor) || actor.mfaVerified !== true) {
      sendApiError(
        req,
        res,
        403,
        'MFA_REQUIRED',
        'MFA-verified Platform Administrator session is required to modify Sandbox Rules.'
      );
      return;
    }
    if (!isPlatformAdminActor(actor)) {
      sendApiError(
        req,
        res,
        403,
        'FORBIDDEN',
        'Forbidden: Only the Platform Administrator can update Sandbox Rules.'
      );
      return;
    }
    const updated = updateSandboxRules(req.body ?? {});
    if (!updated.ok) {
      sendApiError(req, res, 400, 'INVALID_SANDBOX_RULES', updated.error);
      return;
    }
    recordRbacAudit({
      actorUid: actor.uid,
      actorUserId: actor.userId,
      actorRole: actor.role,
      action: 'sandbox_rules_updated',
      targetId: 'sandbox_rules',
      summary: `MFA-verified admin ${actor.userId} updated Sandbox Rules (batchCap=${updated.rules.maxBatchSize}, maxValue=$${updated.rules.maxSingleReturnValueUsd})`,
    });
    res.json({
      ok: true,
      mfa_enforced: true,
      ...getSandboxRulesSummary(),
    });
  });

  // =========================================================================
  // CONFIGURABLE TOKEN-BUCKET RATE LIMITING
  // =========================================================================

  app.get('/api/v1/rate-limit', (req: ApiRequest, res: Response) => {
    const status = getRateLimitStatus({
      clientIp: getClientIp(req),
      rawRmsSource: req.header('x-rms-source'),
    });
    res.json(status);
  });

  app.put('/api/v1/rate-limit', (req: ApiRequest, res: Response) => {
    const body = req.body as Record<string, unknown> | undefined;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      sendApiError(req, res, 400, 'INVALID_BODY', 'Rate limit configuration must be a JSON object.');
      return;
    }
    const result = updateRateLimitConfig(body);
    if (!result.ok) {
      sendApiError(req, res, 400, 'INVALID_RATE_LIMIT_CONFIG', result.error);
      return;
    }
    const status = getRateLimitStatus({
      clientIp: getClientIp(req),
      rawRmsSource: req.header('x-rms-source'),
    });
    res.json({ ok: true, ...status });
  });

  app.post('/api/v1/rate-limit/reset', (req: ApiRequest, res: Response) => {
    const body = req.body as { buckets_only?: unknown } | undefined;
    const bucketsOnly = Boolean(body && typeof body === 'object' && body.buckets_only === true);
    resetRateLimiter({ bucketsOnly });
    const status = getRateLimitStatus({
      clientIp: getClientIp(req),
      rawRmsSource: req.header('x-rms-source'),
    });
    res.json({ ok: true, buckets_only: bucketsOnly, ...status });
  });

  // =========================================================================
  // DENY DECISION EMAIL WEBHOOK ALERTS
  // =========================================================================

  app.get('/api/v1/alerts/webhooks', (_req: ApiRequest, res: Response) => {
    const { webhooks, deliveries } = listDenyEmailWebhooks();
    res.json({
      total: webhooks.length,
      webhooks,
      deliveries,
    });
  });

  app.post('/api/v1/alerts/webhooks', (req: ApiRequest, res: Response) => {
    const body = req.body as Record<string, unknown> | undefined;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      sendApiError(req, res, 400, 'INVALID_BODY', 'Webhook configuration must be a JSON object.');
      return;
    }
    const result = createDenyEmailWebhook({
      name: body.name,
      webhook_url: body.webhook_url,
      recipients: body.recipients,
      min_risk_score: body.min_risk_score ?? activePolicy.denyThreshold,
      include_payload_details: body.include_payload_details,
      enabled: body.enabled,
    });
    if (!result.ok) {
      sendApiError(req, res, 400, 'INVALID_WEBHOOK_CONFIG', result.error);
      return;
    }
    res.status(201).json({ ok: true, webhook: result.webhook });
  });

  app.patch('/api/v1/alerts/webhooks/:id', (req: ApiRequest, res: Response) => {
    const id = req.params.id?.trim();
    const body = req.body as Record<string, unknown> | undefined;
    if (!id || !body || typeof body !== 'object' || Array.isArray(body)) {
      sendApiError(req, res, 400, 'INVALID_BODY', 'Provide a valid webhook ID and update fields.');
      return;
    }
    const result = updateDenyEmailWebhook(id, {
      name: body.name,
      webhook_url: body.webhook_url,
      recipients: body.recipients,
      min_risk_score: body.min_risk_score,
      include_payload_details: body.include_payload_details,
      enabled: body.enabled,
    });
    if (!result.ok) {
      sendApiError(
        req,
        res,
        result.status,
        result.status === 404 ? 'WEBHOOK_NOT_FOUND' : 'INVALID_WEBHOOK_CONFIG',
        result.error
      );
      return;
    }
    res.json({ ok: true, webhook: result.webhook });
  });

  app.delete('/api/v1/alerts/webhooks/:id', (req: ApiRequest, res: Response) => {
    const id = req.params.id?.trim();
    if (!id || !deleteDenyEmailWebhook(id)) {
      sendApiError(req, res, 404, 'WEBHOOK_NOT_FOUND', `No DENY email webhook found with id '${id ?? ''}'.`);
      return;
    }
    res.json({ ok: true, deleted_id: id });
  });

  app.post('/api/v1/alerts/webhooks/:id/test', async (req: ApiRequest, res: Response) => {
    const id = req.params.id?.trim();
    const webhook = id ? findDenyEmailWebhook(id) : undefined;
    if (!webhook) {
      sendApiError(req, res, 404, 'WEBHOOK_NOT_FOUND', `No DENY email webhook found with id '${id ?? ''}'.`);
      return;
    }

    const testRequest: ReturnRequest = {
      request_id: `RET-TEST-DENY-${Date.now().toString(36).slice(-4).toUpperCase()}`,
      customer: {
        customer_id: 'C-ALERT-TEST',
        email: 'alert-test-customer@example.com',
        account_created: '2026-11-22T00:00:00Z',
        lifetime_orders: 10,
        lifetime_returns: 9,
        prior_fraud_flags: 2,
        loyalty_tier: 'standard',
      },
      items: [
        {
          sku: 'EL-999',
          name: 'Flagship Workstation Laptop',
          category: 'electronics',
          unit_price: 1999.0,
          quantity: 1,
        },
      ],
      order_date: '2026-11-20T00:00:00Z',
      return_date: new Date().toISOString(),
      reason: 'empty_box',
      opened: true,
      original_packaging: false,
      active_chargeback_dispute: true,
    };

    const agent = new ReturnsFraudAgent(activePolicy);
    const decision = agent.process(testRequest);

    const delivery = await dispatchDenyEmailWebhook({
      webhook,
      decision,
      request: testRequest,
      isTest: true,
      signingSecret: getConfiguredSecret('RMS_WEBHOOK_SECRET'),
    });

    res.json({
      ok: delivery.status === 'delivered',
      delivery,
      webhook,
    });
  });

  app.delete('/api/v1/alerts/deliveries', (_req: ApiRequest, res: Response) => {
    clearAlertDeliveries();
    res.json({ ok: true, cleared: true });
  });

  // =========================================================================
  // ABUSE ALERT ROUTING (CUSTOMER SERVICE & FRAUD OPERATIONS TEAMS)
  // =========================================================================

  app.get('/api/v1/alerts/abuse-routing', (_req: ApiRequest, res: Response) => {
    res.json(getAbuseAlertRoutingState());
  });

  app.put('/api/v1/alerts/abuse-routing', (req: ApiRequest, res: Response) => {
    const body = req.body as Record<string, unknown> | undefined;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      sendApiError(req, res, 400, 'INVALID_BODY', 'Abuse alert routing config must be a JSON object.');
      return;
    }
    const candidate =
      body.config && typeof body.config === 'object' ? body.config : body;
    const result = updateAbuseAlertRoutingConfig(candidate);
    if (!result.ok) {
      sendApiError(req, res, 400, 'INVALID_ABUSE_ROUTING_CONFIG', result.error);
      return;
    }
    activePolicy = {
      ...activePolicy,
      abuseAlertRouting: cloneAbuseAlertRoutingConfig(result.config),
    };
    res.json({ ok: true, ...getAbuseAlertRoutingState() });
  });

  app.post('/api/v1/alerts/abuse-routing/test', async (req: ApiRequest, res: Response) => {
    const body = (req.body ?? {}) as { team?: unknown; scenario?: unknown };
    const requestedTeam =
      body.team === 'customer_service' || body.team === 'fraud_operations'
        ? body.team
        : undefined;
    const scenario = body.scenario === 'gift_card_fraud' ? 'gift_card_fraud' : 'abuse';

    const testRequest: ReturnRequest =
      scenario === 'gift_card_fraud'
        ? {
            request_id: `RET-GC-ALERT-${Date.now().toString(36).slice(-4).toUpperCase()}`,
            customer: {
              customer_id: 'C-GC-TEST',
              email: 'gc.unfunded.drain@example.com',
              account_created: '2026-11-20T00:00:00Z',
              lifetime_orders: 1,
              lifetime_returns: 1,
              prior_fraud_flags: 0,
              loyalty_tier: 'standard',
            },
            items: [
              {
                sku: 'GC-500-DIG',
                name: 'Prepaid Store Gift Card ($500 Unfunded Load)',
                category: 'general',
                unit_price: 500.0,
                quantity: 1,
              },
            ],
            order_date: '2026-11-22T00:00:00Z',
            return_date: new Date().toISOString(),
            reason: 'gift_card_fraud',
            opened: false,
            original_packaging: true,
            original_payment_method: 'gift_card',
            refund_method: 'gift_card',
            gift_card_id: `GC-${Math.floor(1000 + Math.random() * 8999)}-9920`,
            gift_card_loaded: true,
            gift_card_payment_recorded: false,
            gift_card_activated: true,
            gift_card_balance_spent: true,
            gift_card_loaded_amount: 500.0,
            gift_card_spent_amount: 487.5,
            gift_card_load_event: {
              load_id: `GCL-${Date.now().toString(36).slice(-5).toUpperCase()}`,
              card_number: `GC-${Math.floor(1000 + Math.random() * 8999)}-9920`,
              transaction_id: `TXN-${Math.floor(100000 + Math.random() * 899999)}`,
              employee_id: 'EMP-412',
              store_id: 'STR-DAL-04',
              load_amount: 500.0,
              load_timestamp: new Date().toISOString(),
              tender_amount: 0.0,
              activation_status: 'spent',
              risk_score: 0,
              payment_gap: 500.0,
              activation_flag: true,
              employee_override_flag: true,
              manager_override_flag: true,
              register_id: 'REG-04',
              redemption_delay: 4.5,
              customer_id: 'C-GC-TEST',
              employee_risk_score: 84,
              store_risk_score: 76,
            },
            employee_override_flag: true,
            manager_override_flag: true,
            register_id: 'REG-04',
            redemption_delay: 4.5,
            employee_risk_score: 84,
            store_risk_score: 76,
          }
        : {
            request_id: `RET-ABUSE-TEST-${Date.now().toString(36).slice(-4).toUpperCase()}`,
            customer: {
              customer_id: 'C-ABUSE-TEST',
              email: 'serial.wardrober@example.com',
              account_created: '2025-02-14T00:00:00Z',
              lifetime_orders: 12,
              lifetime_returns: 8,
              prior_fraud_flags: 0,
              loyalty_tier: 'standard',
              linked_accounts_count: 3,
              device_fingerprint: 'fp_test_ring09',
              prior_late_returns: 2,
            },
            items: [
              {
                sku: 'APP-881',
                name: 'Designer Runway Coat',
                category: 'apparel',
                unit_price: 680.0,
                quantity: 1,
              },
            ],
            order_date: '2026-10-28T00:00:00Z',
            return_date: new Date().toISOString(),
            reason: 'wrong_size',
            opened: true,
            original_packaging: true,
            tags_removed: true,
            wear_detected: true,
            bracketing_variant_count: 4,
            policy_window_days: 30,
          };

    const agent = new ReturnsFraudAgent(activePolicy);
    const decision = agent.process(testRequest);
    const alerts = await routeAbuseAlerts({
      decision,
      request: testRequest,
      signingSecret: getConfiguredSecret('RMS_WEBHOOK_SECRET'),
      isTest: true,
      filterTeam: requestedTeam,
    });

    if (alerts.length > 0) {
      broadcastSseEvent('abuse_alert:routed', {
        alerts,
        counts: getAbuseAlertRoutingState().counts,
      });
    }

    res.json({
      ok: alerts.length > 0,
      scenario,
      gift_card_fraud_alert: decision.gift_card_fraud_alert,
      gift_card_load: decision.gift_card_load_event,
      ml_features: decision.ml_features,
      ml_assessment: decision.ml_assessment,
      routed_count: alerts.length,
      alerts,
      state: getAbuseAlertRoutingState(),
    });
  });

  app.patch('/api/v1/alerts/abuse-routing/alerts/:id', (req: ApiRequest, res: Response) => {
    const id = req.params.id?.trim();
    const body = req.body as { status?: unknown } | undefined;
    const status = body?.status;
    if (
      !id ||
      (status !== 'routed' && status !== 'acknowledged' && status !== 'resolved')
    ) {
      sendApiError(
        req,
        res,
        400,
        'INVALID_ALERT_STATUS',
        "Status must be 'routed', 'acknowledged', or 'resolved'."
      );
      return;
    }
    const updated = updateRoutedAlertStatus(id, status as RoutedAlertStatus);
    if (!updated) {
      sendApiError(req, res, 404, 'ALERT_NOT_FOUND', `No routed abuse alert found with id '${id}'.`);
      return;
    }
    res.json({ ok: true, alert: updated, counts: getAbuseAlertRoutingState().counts });
  });

  app.delete('/api/v1/alerts/abuse-routing/alerts', (_req: ApiRequest, res: Response) => {
    clearRoutedAbuseAlerts();
    res.json({ ok: true, cleared: true, counts: getAbuseAlertRoutingState().counts });
  });

  // =========================================================================
  // UNIFIED MULTI-SYSTEM RETURN EVENT HUB
  // =========================================================================

  // Directory of all connected source systems & live ingestion statistics
  app.get('/api/v1/systems', (req: ApiRequest, res: Response) => {
    const baseUrl = resolveBaseUrl(req);
    const limit = req.merchantId ?? null;
    const stats = buildSystemStats(limit);
    res.json({
      ingest_url: `${baseUrl}/api/v1/events`,
      batch_ingest_url: `${baseUrl}/api/v1/events/batch`,
      stream_url: `${baseUrl}/api/v1/events/stream`,
      total_systems: stats.length,
      total_events: eventsFor(limit).length,
      systems: stats,
    });
  });

  // Real-time Server-Sent Events (SSE) stream for live multi-system return monitoring
  app.get('/api/v1/events/stream', (req: ApiRequest, res: Response) => {
    if (sseClients.size >= MAX_SSE_CLIENTS) {
      sendApiError(req, res, 503, 'STREAM_CAPACITY', 'Maximum live stream subscribers reached.');
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const limit = req.merchantId ?? null;
    sseShopLimits.set(res, limit);
    sseClients.add(res);

    // Send initial authoritative snapshot immediately on connect
    res.write(
      `event: init\ndata: ${JSON.stringify({
        events: eventsFor(limit).slice(0, 50),
        systems: buildSystemStats(limit),
      })}\n\n`
    );

    const heartbeat = setInterval(() => {
      try {
        res.write(': keep-alive\n\n');
      } catch {
        clearInterval(heartbeat);
        sseClients.delete(res);
      }
    }, 25_000);

    req.on('close', () => {
      clearInterval(heartbeat);
      sseClients.delete(res);
    });
  });

  // Query unified event stream history
  app.get('/api/v1/events', async (req: ApiRequest, res: Response) => {
    const sourceFilter = typeof req.query.source_system === 'string' ? req.query.source_system.trim().toLowerCase() : '';
    const actionFilter = typeof req.query.action === 'string' ? req.query.action.trim() : '';
    const rawLimit = typeof req.query.limit === 'string' ? Number.parseInt(req.query.limit, 10) : 50;
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(MAX_PAGE_SIZE, rawLimit)) : 50;

    if (actionFilter && !VALID_ACTIONS.has(actionFilter as DecisionAction)) {
      sendApiError(req, res, 400, 'INVALID_QUERY', 'action filter must be approve, manual_review, or deny.');
      return;
    }

    const rawOffset = typeof req.query.offset === 'string' ? Number.parseInt(req.query.offset, 10) : 0;
    const offset = Number.isFinite(rawOffset) ? Math.max(0, rawOffset) : 0;
    const where: string[] = [];
    const params: unknown[] = [];
    if (sourceFilter) {
      params.push(sourceFilter);
      where.push(`source_system = $${params.length}`);
    }
    if (actionFilter) {
      params.push(actionFilter);
      where.push(`data->'decision'->>'action' = $${params.length}`);
    }
    if (req.merchantId) {
      params.push(req.merchantId);
      where.push(`lower(data->'normalized_request'->>'merchant_id') = $${params.length}`);
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    try {
      await flushDatabase();
      const pool = getPool();
      const totalRes = await pool.query(`SELECT count(*)::int AS n FROM return_events ${whereSql}`, params);
      const rowsRes = await pool.query(
        `SELECT data FROM return_events ${whereSql} ORDER BY received_at DESC NULLS LAST, seq DESC LIMIT ${limit} OFFSET ${offset}`,
        params
      );
      const total = Number(totalRes.rows[0]?.n ?? 0);
      const events = rowsRes.rows.map((r) => r.data as ReturnEventEnvelope);
      res.json({
        total,
        returned: events.length,
        offset,
        limit,
        next_offset: offset + events.length < total ? offset + events.length : null,
        retention_days: EVENT_RETENTION_DAYS,
        events,
        systems: buildSystemStats(req.merchantId ?? null),
      });
    } catch (err) {
      sendApiError(req, res, 500, 'EVENT_QUERY_FAILED', err instanceof Error ? err.message : 'Unable to read events.');
    }
  });

  // Unified Single Event Ingestion (accepts ANY system's return event!)
  app.post('/api/v1/events', (req: ApiRequest, res: Response) => {
    const start = performance.now();

    if (getConfiguredSecret('RMS_WEBHOOK_SECRET') && req.header('x-webhook-signature')) {
      const check = checkWebhook(req);
      if (!check.ok) {
        sendApiError(req, res, check.status, check.code, check.message);
        return;
      }
    }

    const idempotencyKey = getIdempotencyKey(req);
    const cacheKey = idempotencyKey ? `POST:/events:${req.merchantId ?? ''}:${idempotencyKey}` : null;
    if (cacheKey) {
      const cached = lookupIdempotentResponse(cacheKey);
      if (cached) {
        res.setHeader('X-Idempotency-Replayed', 'true');
        res.status(cached.status).json(cached.body);
        return;
      }
    }

    try {
      const body = req.body as Record<string, unknown> | undefined;
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        sendApiError(req, res, 400, 'INVALID_EVENT', 'Event body must be a JSON object.');
        return;
      }

      const incomingEventId =
        typeof body.event_id === 'string' && body.event_id.trim().length > 0
          ? body.event_id.trim().slice(0, 100)
          : undefined;

      // Idempotent deduplication by event_id
      if (incomingEventId && seenEventIds.has(incomingEventId)) {
        const existing = seenEventIds.get(incomingEventId)!;
        if (req.merchantId && normalizeShopId(existing.normalized_request?.merchant_id) !== req.merchantId) {
          sendApiError(req, res, 409, 'EVENT_ID_TAKEN', 'This event_id is already in use. Send a different one.');
          return;
        }
        res.setHeader('X-Idempotency-Replayed', 'true');
        res.json({
          ok: true,
          deduplicated: true,
          event: existing,
          decision: existing.decision,
          routing_action: existing.routing_action,
        });
        return;
      }

      const explicitSource =
        (typeof body.source_system === 'string' && body.source_system.trim()) ||
        (typeof body.source === 'string' && body.source.trim()) ||
        req.header('x-source-system')?.trim() ||
        req.header('x-rms-source')?.trim() ||
        undefined;

      const rawPayload =
        body.payload && typeof body.payload === 'object' && !Array.isArray(body.payload)
          ? (body.payload as Record<string, unknown>)
          : body;

      const { sourceSystemId, sourceName, defaultEventType, normalized } =
        normalizeSystemEventPayload({
          sourceSystem: explicitSource,
          payload: rawPayload,
          mapping:
            body.mapping && typeof body.mapping === 'object'
              ? (body.mapping as RmsFieldMapping)
              : undefined,
          reasonAliases:
            body.reasonAliases && typeof body.reasonAliases === 'object'
              ? (body.reasonAliases as Record<string, string>)
              : undefined,
        });

      const eventType =
        typeof body.event_type === 'string' && body.event_type.trim().length > 0
          ? body.event_type.trim().slice(0, 80)
          : defaultEventType;

      // API-12/15: the shop must exist and the return data must make sense
      const eventShop = prepareReturn(req, normalized, body.config);
      if (!eventShop.ok) {
        sendApiError(req, res, eventShop.status, eventShop.code, eventShop.message);
        return;
      }
      const eventDataErrors = validateReturnData(normalized, { checkUnknown: false }).errors;
      if (eventDataErrors.length > 0) {
        sendApiError(req, res, 400, 'VALIDATION_ERROR', eventDataErrors[0], eventDataErrors);
        return;
      }
      if (eventShop.merchantId) normalized.merchant_id = eventShop.merchantId;

      // Sanitize untrusted event fields and correlate with recent return events from OTHER systems
      const sanitizedNormalized = sanitizeAndScanReturnRequest(normalized).sanitizedRequest;
      const { enriched, priorCount } = enrichWithCrossSystemHistory(sanitizedNormalized);
      const effectiveConfig = eventShop.config;
      const agent = new ReturnsFraudAgent(effectiveConfig);
      const decision = agent.process(enriched);
      const routingAction = resolveRoutingInstruction(
        decision,
        body.routingPolicy as Partial<RmsRoutingPolicy> | undefined
      );
      const latencyMs = Number((performance.now() - start).toFixed(2));

      recordRealTenantMetric(eventShop.merchantId, decision, latencyMs);
      const ledgerEntry = recordDecision({
        merchantId: eventShop.merchantId ?? null,
        source: sourceName,
        endpoint: 'POST /api/v1/events',
        latencyMs,
        idempotencyKey,
        routingAction,
        decision,
        request: enriched,
      });

      const envelope = emitUnifiedReturnEvent({
        eventId: incomingEventId,
        sourceSystem: sourceSystemId,
        sourceName,
        eventType,
        latencyMs,
        crossSystemHistoryCount: priorCount,
        decisionId: ledgerEntry.decision_id,
        routingAction,
        decision,
        normalizedRequest: enriched,
      });

      const responseBody: Record<string, unknown> = {
        ok: true,
        event: envelope,
        decision_id: ledgerEntry.decision_id,
        decision,
        routing_action: routingAction,
        cli: envelope.cli,
        latency_ms: latencyMs,
        ml_features: decision.ml_features,
        ml_assessment: decision.ml_assessment,
        ...(decision.gift_card_load_event ? { GiftcardLoad: decision.gift_card_load_event } : {}),
      };

      if (cacheKey) {
        storeIdempotentResponse(cacheKey, 200, responseBody);
      }

      res.json(responseBody);
    } catch (err) {
      sendApiError(
        req,
        res,
        400,
        'EVENT_INGESTION_FAILED',
        err instanceof Error ? err.message : 'Unable to ingest return event.'
      );
    }
  });

  // Multi-System Batch Event Ingestion (up to 500 heterogeneous events across all systems)
  app.post('/api/v1/events/batch', (req: ApiRequest, res: Response) => {
    const start = performance.now();
    try {
      const body = req.body as unknown;
      const rawEvents = Array.isArray(body)
        ? body
        : body && typeof body === 'object' && Array.isArray((body as Record<string, unknown>).events)
          ? ((body as Record<string, unknown>).events as unknown[])
          : null;

      if (!rawEvents || rawEvents.length === 0) {
        sendApiError(req, res, 400, 'EMPTY_EVENT_BATCH', 'Provide a non-empty events array.');
        return;
      }
      if (rawEvents.length > 500) {
        sendApiError(req, res, 400, 'EVENT_BATCH_TOO_LARGE', 'Event batch exceeds the 500-event limit.');
        return;
      }

      const results: ReturnEventEnvelope[] = [];
      const rejected: Array<{ index: number; error: string }> = [];
      const summary = { approve: 0, manual_review: 0, deny: 0 };

      let itemIndex = -1;
      for (const item of rawEvents) {
        itemIndex += 1;
        if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
        const itemStart = performance.now();
        const evObj = item as Record<string, unknown>;
        const explicitSource =
          (typeof evObj.source_system === 'string' && evObj.source_system.trim()) ||
          (typeof evObj.source === 'string' && evObj.source.trim()) ||
          undefined;
        const rawPayload =
          evObj.payload && typeof evObj.payload === 'object' && !Array.isArray(evObj.payload)
            ? (evObj.payload as Record<string, unknown>)
            : evObj;

        const { sourceSystemId, sourceName, defaultEventType, normalized } =
          normalizeSystemEventPayload({
            sourceSystem: explicitSource,
            payload: rawPayload,
            mapping:
              evObj.mapping && typeof evObj.mapping === 'object'
                ? (evObj.mapping as RmsFieldMapping)
                : undefined,
            reasonAliases:
              evObj.reasonAliases && typeof evObj.reasonAliases === 'object'
                ? (evObj.reasonAliases as Record<string, string>)
                : undefined,
          });

        const eventType =
          typeof evObj.event_type === 'string' && evObj.event_type.trim()
            ? evObj.event_type.trim().slice(0, 80)
            : defaultEventType;

        const itemShop = prepareReturn(
          req,
          normalized,
          !Array.isArray(body) && body && typeof body === 'object' ? (body as Record<string, unknown>).config : undefined
        );
        const itemDataErrors = validateReturnData(normalized, { checkUnknown: false }).errors;
        if (!itemShop.ok || itemDataErrors.length > 0) {
          rejected.push({ index: itemIndex, error: !itemShop.ok ? itemShop.message : itemDataErrors[0] });
          continue;
        }
        if (itemShop.merchantId) normalized.merchant_id = itemShop.merchantId;

        const sanitizedNormalized = sanitizeAndScanReturnRequest(normalized).sanitizedRequest;
        const { enriched, priorCount } = enrichWithCrossSystemHistory(sanitizedNormalized);
        const agent = new ReturnsFraudAgent(itemShop.config);
        const decision = agent.process(enriched);
        const routingAction = resolveRoutingInstruction(decision, undefined);
        const itemLatency = Number((performance.now() - itemStart).toFixed(2));

        recordRealTenantMetric(itemShop.merchantId, decision, itemLatency);
        const ledgerEntry = recordDecision({
          merchantId: itemShop.merchantId ?? null,
          source: sourceName,
          endpoint: 'POST /api/v1/events/batch',
          latencyMs: itemLatency,
          idempotencyKey: null,
          routingAction,
          decision,
          request: enriched,
        });

        const envelope = emitUnifiedReturnEvent({
          eventId: typeof evObj.event_id === 'string' ? evObj.event_id : undefined,
          sourceSystem: sourceSystemId,
          sourceName,
          eventType,
          latencyMs: itemLatency,
          crossSystemHistoryCount: priorCount,
          decisionId: ledgerEntry.decision_id,
          routingAction,
          decision,
          normalizedRequest: enriched,
        });

        summary[decision.action] += 1;
        results.push(envelope);
      }

      const latencyMs = Number((performance.now() - start).toFixed(2));
      res.json({
        ok: true,
        count: results.length,
        rejected_count: rejected.length,
        rejected,
        summary,
        events: results,
        systems: buildSystemStats(req.merchantId ?? null),
        latency_ms: latencyMs,
      });
    } catch (err) {
      sendApiError(
        req,
        res,
        400,
        'EVENT_BATCH_FAILED',
        err instanceof Error ? err.message : 'Batch event ingestion failed.'
      );
    }
  });

  // Clear unified event stream & reset customer history index
  app.delete('/api/v1/events', (_req: ApiRequest, res: Response) => {
    eventStreamLog.length = 0;
    seenEventIds.clear();
    customerEventHistory.clear();
    broadcastSseEvent('events:cleared', { systems: buildSystemStats() });
    res.json({ ok: true, cleared: true });
  });

  // Discovery: Machine-Readable OpenAPI 3.1.0 Specification
  app.get('/api/v1/openapi.json', (req: ApiRequest, res: Response) => {
    const spec = buildOpenApiSpec(resolveBaseUrl(req));
    res.json(spec);
  });

  // Catalog: All 18 Signals (Core + Return Abuse + Refund Fraud)
  app.get('/api/v1/signals', (_req: ApiRequest, res: Response) => {
    const signals = (Object.keys(SIGNAL_METADATA) as SignalName[]).map((name) => ({
      name,
      ...SIGNAL_METADATA[name],
    }));
    res.json({
      total: signals.length,
      domains: {
        core: signals.filter((s) => s.domain === 'core').length,
        return_abuse: signals.filter((s) => s.domain === 'return_abuse').length,
        refund_fraud: signals.filter((s) => s.domain === 'refund_fraud').length,
      },
      signals,
    });
  });

  // Policy: Read Active Server Scoring Policy
  app.get('/api/v1/policy', (_req: ApiRequest, res: Response) => {
    res.json({
      policy: activePolicy,
      is_default: JSON.stringify(activePolicy) === JSON.stringify(DEFAULT_RULE_CONFIG),
    });
  });

  // Policy: Update Active Server Scoring Policy
  app.put('/api/v1/policy', (req: ApiRequest, res: Response) => {
    const body = req.body as Record<string, unknown> | undefined;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      sendApiError(req, res, 400, 'INVALID_POLICY', 'Policy update payload must be a JSON object.');
      return;
    }
    const candidate =
      body.policy && typeof body.policy === 'object' ? body.policy : body;
    let updated: RuleConfig | undefined;
    try {
      updated = sanitizeRuleConfig(candidate, activePolicy, true);
    } catch (e) {
      if (e instanceof PolicyValidationError) {
        sendApiError(req, res, 400, 'INVALID_POLICY', e.problems.join(' '));
        return;
      }
      throw e;
    }
    if (!updated) {
      sendApiError(req, res, 400, 'INVALID_POLICY', 'Unable to parse scoring policy configuration.');
      return;
    }
    activePolicy = updated;
    syncAbuseAlertRoutingFromPolicy(activePolicy.abuseAlertRouting);
    res.json({
      ok: true,
      policy: activePolicy,
      is_default: JSON.stringify(activePolicy) === JSON.stringify(DEFAULT_RULE_CONFIG),
    });
  });

  // Policy: Reset to Defaults
  app.post('/api/v1/policy/reset', (_req: ApiRequest, res: Response) => {
    activePolicy = {
      ...DEFAULT_RULE_CONFIG,
      returnAbuseAutomation: {
        ...DEFAULT_RULE_CONFIG.returnAbuseAutomation,
        autoDenySignals: [...DEFAULT_RULE_CONFIG.returnAbuseAutomation.autoDenySignals],
      },
      abuseAlertRouting: cloneAbuseAlertRoutingConfig(DEFAULT_RULE_CONFIG.abuseAlertRouting),
      automatedMitigations: DEFAULT_RULE_CONFIG.automatedMitigations.map((r) => ({ ...r })),
      conditions: { ...DEFAULT_RULE_CONDITIONS, highAbuseCategories: [...DEFAULT_RULE_CONDITIONS.highAbuseCategories] },
      alwaysReviewAbove: null,
      reasonAliases: {},
      weights: { ...DEFAULT_RULE_CONFIG.weights },
    };
    syncAbuseAlertRoutingFromPolicy(activePolicy.abuseAlertRouting);
    res.json({
      ok: true,
      policy: activePolicy,
      is_default: true,
    });
  });

  // Scoring: Single Return Request (Canonical or Custom RMS Mapped Payload)
  app.post('/api/v1/returns/score', async (req: ApiRequest, res: Response) => {
    const start = performance.now();
    const idempotencyKey = getIdempotencyKey(req);
    const cacheKey = idempotencyKey ? `POST:/returns/score:${req.merchantId ?? ''}:${idempotencyKey}` : null;
    if (!requireIdempotencyKey(req, res)) return;

    if (cacheKey) {
      const cached = lookupIdempotentResponse(cacheKey);
      if (cached) {
        res.setHeader('X-Idempotency-Replayed', 'true');
        res.status(cached.status).json(cached.body);
        return;
      }
    }

    try {
      const body = req.body as Record<string, unknown> | undefined;
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        sendApiError(req, res, 400, 'INVALID_BODY', 'Request body must be a JSON object.');
        return;
      }

      let normalizedRequest: ReturnRequest;
      if (body.payload && typeof body.payload === 'object' && body.mapping && typeof body.mapping === 'object') {
        normalizedRequest = normalizeRmsPayload(
          body.payload as Record<string, unknown>,
          body.mapping as RmsFieldMapping,
          (body.reasonAliases as Record<string, string>) ?? {}
        );
      } else if (body.request && isCanonicalReturnRequest(body.request)) {
        normalizedRequest = body.request;
      } else if (isCanonicalReturnRequest(body)) {
        normalizedRequest = body;
      } else {
        sendApiError(
          req,
          res,
          400,
          'INVALID_RETURN_REQUEST',
          'Provide either a canonical ReturnRequest (request_id, customer, items) or { payload, mapping }.'
        );
        return;
      }

      const prepared = prepareReturn(req, normalizedRequest, body.config);
      if (!prepared.ok) {
        sendApiError(req, res, prepared.status, prepared.code, prepared.message);
        return;
      }
      const resolvedMerchantId = prepared.merchantId;
      if (resolvedMerchantId) {
        normalizedRequest.merchant_id = resolvedMerchantId;
      }

      const validationErrors = validateCanonicalRequest(normalizedRequest);
      const dataCheck = validateReturnData(normalizedRequest, {
        checkUnknown: !(body.payload && body.mapping),
      });
      validationErrors.push(...dataCheck.errors);
      if (validationErrors.length > 0) {
        sendApiError(
          req,
          res,
          400,
          'VALIDATION_ERROR',
          validationErrors[0],
          validationErrors
        );
        return;
      }

      if (await isRequestIdAlreadyScored(normalizedRequest.request_id, resolvedMerchantId)) {
        sendApiError(
          req,
          res,
          409,
          'DUPLICATE_REQUEST_ID',
          `Return ${normalizedRequest.request_id} has already been scored. Use a new request_id for a new return, or replay with the original Idempotency-Key.`
        );
        return;
      }

      const effectiveConfig = prepared.config;
      normalizedRequest = sanitizeAndScanReturnRequest(normalizedRequest).sanitizedRequest;
      const agent = new ReturnsFraudAgent(effectiveConfig);
      const decision = agent.process(normalizedRequest);
      const routingAction = resolveRoutingInstruction(
        decision,
        body.routingPolicy as Partial<RmsRoutingPolicy> | undefined
      );
      const latencyMs = Number((performance.now() - start).toFixed(2));
      recordRealTenantMetric(resolvedMerchantId, decision, latencyMs);

      const source =
        typeof body.source === 'string' && body.source.trim().length > 0
          ? body.source.trim().slice(0, 60)
          : req.header('x-rms-source')?.trim().slice(0, 60) || 'rest-api';

      const ledgerEntry = recordDecision({
        merchantId: resolvedMerchantId ?? null,
        source,
        endpoint: 'POST /api/v1/returns/score',
        latencyMs,
        idempotencyKey,
        routingAction,
        decision,
        request: normalizedRequest,
      });

      const resolvedSys = resolveSourceSystemId(source, normalizedRequest as unknown as Record<string, unknown>);
      const sysMeta = SYSTEM_REGISTRY_MAP[resolvedSys];
      emitUnifiedReturnEvent({
        sourceSystem: resolvedSys,
        sourceName: sysMeta?.name ?? source,
        eventType: sysMeta?.event_type ?? 'rest.return.scored',
        latencyMs,
        crossSystemHistoryCount: 0,
        decisionId: ledgerEntry.decision_id,
        routingAction,
        decision,
        normalizedRequest,
      });

      const responseBody: Record<string, unknown> = {
        decision_id: ledgerEntry.decision_id,
        request_id: decision.request_id,
        merchant_id: resolvedMerchantId ?? null,
        scored_at: ledgerEntry.scored_at,
        source,
        request: normalizedRequest,
        decision,
        routing_action: routingAction,
        cli: ledgerEntry.cli,
        latency_ms: latencyMs,
      };

      if (cacheKey) {
        storeIdempotentResponse(cacheKey, 200, responseBody);
      }

      res.json(responseBody);
    } catch (err) {
      sendApiError(
        req,
        res,
        400,
        'SCORING_FAILED',
        err instanceof Error ? err.message : 'Unable to score return request.'
      );
    }
  });

  // Scoring: Batch Return Requests (up to 500 items, canonical or mapped payloads)
  app.post('/api/v1/returns/batch', async (req: ApiRequest, res: Response) => {
    const start = performance.now();
    const idempotencyKey = getIdempotencyKey(req);
    const cacheKey = idempotencyKey ? `POST:/returns/batch:${req.merchantId ?? ''}:${idempotencyKey}` : null;
    if (!requireIdempotencyKey(req, res)) return;

    if (cacheKey) {
      const cached = lookupIdempotentResponse(cacheKey);
      if (cached) {
        res.setHeader('X-Idempotency-Replayed', 'true');
        res.status(cached.status).json(cached.body);
        return;
      }
    }

    try {
      const body = req.body as unknown;
      let normalizedList: ReturnRequest[] | null = null;
      let batchConfigBody: unknown;
      let routingPolicyObj: Partial<RmsRoutingPolicy> | undefined;
      let source = req.header('x-rms-source')?.trim().slice(0, 60) || 'rest-batch';

      if (Array.isArray(body)) {
        if (body.length === 0) {
          sendApiError(req, res, 400, 'EMPTY_BATCH', 'Provide a non-empty array of return requests.');
          return;
        }
        if (body.length > 500) {
          sendApiError(req, res, 400, 'BATCH_TOO_LARGE', 'Batch size exceeds the 500-request limit.');
          return;
        }
        for (let i = 0; i < body.length; i++) {
          if (!isCanonicalReturnRequest(body[i])) {
            sendApiError(
              req,
              res,
              400,
              'INVALID_BATCH_ITEM',
              `Item at index ${i} must include request_id, customer, and non-empty items array.`
            );
            return;
          }
        }
        normalizedList = body as ReturnRequest[];
      } else if (body && typeof body === 'object') {
        const obj = body as Record<string, unknown>;
        if (typeof obj.source === 'string' && obj.source.trim()) {
          source = obj.source.trim().slice(0, 60);
        }
        batchConfigBody = obj.config;
        routingPolicyObj = obj.routingPolicy as Partial<RmsRoutingPolicy> | undefined;

        if (Array.isArray(obj.requests)) {
          if (obj.requests.length === 0) {
            sendApiError(req, res, 400, 'EMPTY_BATCH', 'requests array must not be empty.');
            return;
          }
          if (obj.requests.length > 500) {
            sendApiError(req, res, 400, 'BATCH_TOO_LARGE', 'Batch size exceeds the 500-request limit.');
            return;
          }
          for (let i = 0; i < obj.requests.length; i++) {
            if (!isCanonicalReturnRequest(obj.requests[i])) {
              sendApiError(
                req,
                res,
                400,
                'INVALID_BATCH_ITEM',
                `requests[${i}] must include request_id, customer, and non-empty items array.`
              );
              return;
            }
          }
          normalizedList = obj.requests as ReturnRequest[];
        } else if (Array.isArray(obj.payloads) && obj.mapping && typeof obj.mapping === 'object') {
          if (obj.payloads.length === 0) {
            sendApiError(req, res, 400, 'EMPTY_BATCH', 'payloads array must not be empty.');
            return;
          }
          if (obj.payloads.length > 500) {
            sendApiError(req, res, 400, 'BATCH_TOO_LARGE', 'Batch size exceeds the 500-request limit.');
            return;
          }
          normalizedList = obj.payloads.map((rawItem) =>
            normalizeRmsPayload(
              (rawItem && typeof rawItem === 'object' ? rawItem : {}) as Record<string, unknown>,
              obj.mapping as RmsFieldMapping,
              (obj.reasonAliases as Record<string, string>) ?? {}
            )
          );
        }
      }

      if (!normalizedList) {
        sendApiError(
          req,
          res,
          400,
          'INVALID_BATCH_BODY',
          'Provide a canonical ReturnRequest array, { requests, config }, or { payloads, mapping }.'
        );
        return;
      }

      // SCORE-03/04/05 + API-12/14/15: the whole batch is refused (nothing is recorded) if any return is bad,
      // names a missing or suspended shop, or was already scored.
      const batchErrors: string[] = [];
      const seenIds = new Set<string>();
      const fromMapping = !Array.isArray(body) && Array.isArray((body as Record<string, unknown>).payloads);
      let shopFailure: { status: number; code: string } | null = null;
      const shopOfItem: Array<string | undefined> = [];
      const configOfItem: Array<RuleConfig | undefined> = [];
      normalizedList.forEach((item, i) => {
        const shop = prepareReturn(req, item, batchConfigBody);
        configOfItem.push(shop.ok ? shop.config : undefined);
        if (!shop.ok) {
          shopFailure = shopFailure ?? { status: shop.status, code: shop.code };
          batchErrors.push(`item ${i} (${item?.request_id ?? 'no id'}): ${shop.message}`);
          shopOfItem.push(undefined);
        } else {
          shopOfItem.push(shop.merchantId);
          if (shop.merchantId && item && typeof item === 'object') item.merchant_id = shop.merchantId;
        }
      });
      const alreadyScoredByShop = new Map<string, Set<string>>();
      for (const shopId of new Set(shopOfItem.map((x) => x ?? ''))) {
        const ids = normalizedList
          .filter((_, i) => (shopOfItem[i] ?? '') === shopId)
          .map((i) => i?.request_id)
          .filter((x): x is string => typeof x === 'string');
        alreadyScoredByShop.set(shopId, await findAlreadyScored(ids, shopId || null));
      }
      normalizedList.forEach((item, i) => {
        const itemErrors = [
          ...validateCanonicalRequest(item),
          ...validateReturnData(item, { checkUnknown: !fromMapping }).errors,
        ];
        itemErrors.forEach((e) => batchErrors.push(`item ${i} (${item?.request_id ?? 'no id'}): ${e}`));
        if (typeof item?.request_id === 'string') {
          const key = `${shopOfItem[i] ?? ''}|${item.request_id}`;
          if (seenIds.has(key)) {
            batchErrors.push(`item ${i}: request_id ${item.request_id} appears more than once in this batch.`);
          } else if (alreadyScoredByShop.get(shopOfItem[i] ?? '')?.has(item.request_id)) {
            batchErrors.push(`item ${i}: request_id ${item.request_id} has already been scored.`);
          }
          seenIds.add(key);
        }
      });
      if (batchErrors.length > 0) {
        const failure = shopFailure as { status: number; code: string } | null;
        sendApiError(
          req,
          res,
          failure && batchErrors.every((e) => /shop|tenant|merchant/i.test(e)) ? failure.status : 400,
          failure && batchErrors.every((e) => /shop|tenant|merchant/i.test(e)) ? failure.code : 'VALIDATION_ERROR',
          `${batchErrors.length} problem(s) found; nothing was scored. First: ${batchErrors[0]}`,
          batchErrors.slice(0, 50)
        );
        return;
      }

      normalizedList = normalizedList.map(
        (item) => sanitizeAndScanReturnRequest(item).sanitizedRequest
      );
      // Each return is scored with the rules of its own shop (and counted for that shop).
      const agentsByShop = new Map<string, ReturnsFraudAgent>();
      const agentFor = (i: number): ReturnsFraudAgent => {
        const key = shopOfItem[i] ?? '';
        let a = agentsByShop.get(key);
        if (!a) {
          a = new ReturnsFraudAgent(configOfItem[i] ?? activePolicy);
          agentsByShop.set(key, a);
        }
        return a;
      };
      const decisions = normalizedList.map((item, i) => agentFor(i).process(item));
      const summary: Record<DecisionAction, number> = { approve: 0, manual_review: 0, deny: 0 };
      for (const d of decisions) summary[d.action] += 1;
      const latencyMs = Number((performance.now() - start).toFixed(2));
      const perItemLatency = Number((latencyMs / decisions.length).toFixed(2));

      const decisionIds: string[] = [];
      decisions.forEach((dec, idx) => {
        const routingAction = resolveRoutingInstruction(dec, routingPolicyObj);
        recordRealTenantMetric(shopOfItem[idx], dec, perItemLatency);
        const entry = recordDecision({
          merchantId: shopOfItem[idx] ?? null,
          source,
          endpoint: 'POST /api/v1/returns/batch',
          latencyMs: perItemLatency,
          idempotencyKey,
          routingAction,
          decision: dec,
          request: normalizedList[idx],
        });
        decisionIds.push(entry.decision_id);
      });

      const responseBody: Record<string, unknown> = {
        batch_id: `bat_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
        count: decisions.length,
        decision_ids: decisionIds,
        decisions,
        summary,
        cli: formatCliBatch(decisions, summary),
        latency_ms: latencyMs,
      };

      if (cacheKey) {
        storeIdempotentResponse(cacheKey, 200, responseBody);
      }

      res.json(responseBody);
    } catch (err) {
      sendApiError(
        req,
        res,
        400,
        'BATCH_SCORING_FAILED',
        err instanceof Error ? err.message : 'Batch scoring failed.'
      );
    }
  });

  // Decisions Audit Ledger: List with optional filters
  app.get('/api/v1/decisions', async (req: ApiRequest, res: Response) => {
    const actionParam = typeof req.query.action === 'string' ? req.query.action.trim() : '';
    const domainParam = typeof req.query.domain === 'string' ? req.query.domain.trim() : '';
    const sourceParam = typeof req.query.source === 'string' ? req.query.source.trim().toLowerCase() : '';
    const rawLimit = typeof req.query.limit === 'string' ? Number.parseInt(req.query.limit, 10) : 50;
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(MAX_PAGE_SIZE, rawLimit)) : 50;

    if (actionParam && !VALID_ACTIONS.has(actionParam as DecisionAction)) {
      sendApiError(req, res, 400, 'INVALID_QUERY', 'action filter must be approve, manual_review, or deny.');
      return;
    }
    if (domainParam && !VALID_DOMAINS.has(domainParam as SignalDomain)) {
      sendApiError(req, res, 400, 'INVALID_QUERY', 'domain filter must be core, return_abuse, or refund_fraud.');
      return;
    }

    // Read from PostgreSQL so every saved decision can be paged through (not just the newest few).
    const rawOffset = typeof req.query.offset === 'string' ? Number.parseInt(req.query.offset, 10) : 0;
    const offset = Number.isFinite(rawOffset) ? Math.max(0, rawOffset) : 0;
    const where: string[] = [];
    const params: unknown[] = [];
    const add = (sql: string, value: unknown) => {
      params.push(value);
      where.push(sql.replace('?', `$${params.length}`));
    };
    // A shop key sees only the decisions its own key created.
    // QUEUE-06: operators can narrow to one shop (or "unassigned" for returns with no shop).
    const merchantParam = typeof req.query.merchant_id === 'string' ? req.query.merchant_id.trim().toLowerCase() : '';
    if (req.merchantId) add('merchant_id = ?', req.merchantId);
    else if (merchantParam === 'unassigned') where.push('merchant_id IS NULL');
    else if (merchantParam) add('merchant_id = ?', merchantParam);
    if (actionParam) add('action = ?', actionParam);
    // The Review Queue asks for the saved decisions of the returns it shows (up to 200 IDs per call).
    const idsParam = typeof req.query.request_ids === 'string' ? req.query.request_ids : '';
    if (idsParam) {
      const ids = idsParam.split(',').map((x) => x.trim()).filter((x) => /^[a-zA-Z0-9._-]{1,128}$/.test(x)).slice(0, 200);
      add('request_id = ANY(?::text[])', ids);
    }
    if (sourceParam) add(`lower(source) LIKE ?`, `%${sourceParam.replace(/[%_\\]/g, '')}%`);
    if (domainParam) add(`COALESCE((data->'decision'->'domain_scores'->>?)::numeric, 0) > 0`, domainParam);
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    try {
      await flushDatabase();
      const pool = getPool();
      const totalRes = await pool.query(`SELECT count(*)::int AS n FROM decisions ${whereSql}`, params);
      const rowsRes = await pool.query(
        `SELECT data FROM decisions ${whereSql} ORDER BY scored_at DESC NULLS LAST, seq DESC LIMIT ${limit} OFFSET ${offset}`,
        params
      );
      const total = Number(totalRes.rows[0]?.n ?? 0);
      const items = rowsRes.rows.map((r) => r.data as DecisionLedgerRecord);
      res.json({
        total,
        returned: items.length,
        offset,
        limit,
        next_offset: offset + items.length < total ? offset + items.length : null,
        retention_days: DECISION_RETENTION_DAYS,
        decisions: items,
      });
    } catch (err) {
      sendApiError(req, res, 500, 'DECISION_QUERY_FAILED', err instanceof Error ? err.message : 'Unable to read decisions.');
    }
  });

  // Decisions Audit Ledger: Lookup single decision by decision_id or request_id
  app.get('/api/v1/decisions/:id', (req: ApiRequest, res: Response) => {
    const id = req.params.id?.trim();
    if (!id) {
      sendApiError(req, res, 400, 'INVALID_ID', 'Decision or request ID is required.');
      return;
    }
    const found = decisionLedger.find(
      (entry) =>
        (entry.decision_id === id || entry.request_id === id) &&
        (!req.merchantId || entry.merchant_id === req.merchantId)
    );
    if (!found) {
      sendApiError(
        req,
        res,
        404,
        'DECISION_NOT_FOUND',
        `No scored decision found matching '${id}'.`
      );
      return;
    }
    res.json(found);
  });

  // Decisions Audit Ledger: Clear
  app.delete('/api/v1/decisions', (req: ApiRequest, res: Response) => {
    // Audit history cannot be cleared by anyone. The attempt is recorded.
    recordRbacAudit({
      actorUid: 'api',
      actorUserId: req.merchantId ?? 'api_caller',
      actorRole: 'merchant_user',
      action: 'audit_clear_blocked',
      targetId: 'decision_ledger',
      summary: 'Blocked an attempt to clear the decision audit history.',
    });
    sendApiError(req, res, 403, 'AUDIT_HISTORY_PROTECTED', 'The audit history cannot be cleared.');
  });

  // Warehouse stock updates from the client's warehouse system (used by the Ghost Return Monitor).
  app.post('/api/v1/warehouse/stock-updates', (req: ApiRequest, res: Response) => {
    const result = ingestWarehouseUpdates(req.body, req.merchantId ?? null);
    if (!result.ok) {
      sendApiError(req, res, 400, 'VALIDATION_ERROR', result.error, result.details);
      return;
    }
    res.status(201).json({ ok: true, accepted: result.accepted, duplicates: result.duplicates });
  });

  app.get('/api/v1/warehouse/stock-updates', (req: ApiRequest, res: Response) => {
    const raw = typeof req.query.limit === 'string' ? Number.parseInt(req.query.limit, 10) : 200;
    const updates = listWarehouseUpdates(req.merchantId ?? null, Number.isFinite(raw) ? raw : 200);
    res.json({ ok: true, count: updates.length, updates });
  });

  // Universal RMS Webhook Receiver
  app.post('/api/v1/webhooks/rms', (req: ApiRequest, res: Response) => {
    const start = performance.now();
    const check = checkWebhook(req);
    if (!check.ok) {
      sendApiError(req, res, check.status, check.code, check.message);
      return;
    }

    try {
      const body = req.body as Record<string, unknown> | undefined;
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        sendApiError(req, res, 400, 'INVALID_BODY', 'Webhook body must be a JSON object.');
        return;
      }

      const source =
        typeof body.source === 'string' && body.source.trim().length > 0
          ? body.source.trim().slice(0, 60)
          : req.header('x-rms-source')?.trim().slice(0, 60) || 'custom-rms';

      let normalizedRequest: ReturnRequest;
      if (body.payload && typeof body.payload === 'object' && body.mapping && typeof body.mapping === 'object') {
        normalizedRequest = normalizeRmsPayload(
          body.payload as Record<string, unknown>,
          body.mapping as RmsFieldMapping,
          (body.reasonAliases as Record<string, string>) ?? {}
        );
      } else if (isCanonicalReturnRequest(body)) {
        normalizedRequest = body;
      } else {
        sendApiError(
          req,
          res,
          400,
          'INVALID_WEBHOOK_PAYLOAD',
          'Webhook body must be either a canonical ReturnRequest or { source, payload, mapping }.'
        );
        return;
      }

      // API-12/14/15 + SCORE-08/09: same shop, rules and input checks as the score route
      const hookPrepared = prepareReturn(req, normalizedRequest, body.config);
      if (!hookPrepared.ok) {
        sendApiError(req, res, hookPrepared.status, hookPrepared.code, hookPrepared.message);
        return;
      }
      const hookErrors = [
        ...validateCanonicalRequest(normalizedRequest),
        // "source", "config" and "routingPolicy" are webhook settings, not return fields
        ...validateReturnData(
          Object.fromEntries(
            Object.entries(normalizedRequest as unknown as Record<string, unknown>).filter(
              ([k]) => !['source', 'config', 'routingPolicy'].includes(k)
            )
          ),
          { checkUnknown: !(body.payload && body.mapping) }
        ).errors,
      ];
      if (hookErrors.length > 0) {
        sendApiError(req, res, 400, 'VALIDATION_ERROR', hookErrors[0], hookErrors);
        return;
      }
      const hookShop = hookPrepared;
      if (hookShop.merchantId) normalizedRequest.merchant_id = hookShop.merchantId;
      const effectiveConfig = hookPrepared.config;
      normalizedRequest = sanitizeAndScanReturnRequest(normalizedRequest).sanitizedRequest;
      const agent = new ReturnsFraudAgent(effectiveConfig);
      const decision = agent.process(normalizedRequest);
      recordRealTenantMetric(hookShop.merchantId, decision, Number((performance.now() - start).toFixed(2)));
      const routingAction = resolveRoutingInstruction(
        decision,
        body.routingPolicy as Partial<RmsRoutingPolicy> | undefined
      );
      const latencyMs = Number((performance.now() - start).toFixed(2));
      const receivedAt = new Date().toISOString();

      const delivery: WebhookDeliveryLog = {
        id: `wh_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
        received_at: receivedAt,
        source,
        request_id: decision.request_id,
        action: decision.action,
        risk_score: decision.risk_score,
        total_value: decision.total_value,
        routing_action: routingAction,
        latency_ms: latencyMs,
        signals: decision.signals.map((s) => `${s.name}(+${s.points})`),
        normalized_request: normalizedRequest,
      };

      webhookLogs.unshift(delivery);
      if (webhookLogs.length > MAX_WEBHOOK_LOGS) {
        webhookLogs.length = MAX_WEBHOOK_LOGS;
      }

      const ledgerEntry = recordDecision({
        merchantId: hookShop.merchantId ?? null,
        source,
        endpoint: 'POST /api/v1/webhooks/rms',
        latencyMs,
        idempotencyKey: getIdempotencyKey(req),
        routingAction,
        decision,
        request: normalizedRequest,
      });

      const resolvedSys = resolveSourceSystemId(source, normalizedRequest as unknown as Record<string, unknown>);
      const sysMeta = SYSTEM_REGISTRY_MAP[resolvedSys];
      emitUnifiedReturnEvent({
        sourceSystem: resolvedSys,
        sourceName: sysMeta?.name ?? source,
        eventType: sysMeta?.event_type ?? 'webhook.rms.received',
        latencyMs,
        crossSystemHistoryCount: 0,
        decisionId: ledgerEntry.decision_id,
        routingAction,
        decision,
        normalizedRequest,
      });

      res.json({
        ok: true,
        delivery_id: delivery.id,
        decision_id: ledgerEntry.decision_id,
        source,
        received_at: receivedAt,
        latency_ms: latencyMs,
        normalized_request: normalizedRequest,
        decision,
        routing_action: routingAction,
        cli: ledgerEntry.cli,
      });
    } catch (err) {
      sendApiError(
        req,
        res,
        400,
        'WEBHOOK_PROCESSING_FAILED',
        err instanceof Error ? err.message : 'Failed to process RMS webhook payload.'
      );
    }
  });

  app.get('/api/v1/webhooks/logs', (_req: ApiRequest, res: Response) => {
    res.json({ logs: webhookLogs });
  });

  app.delete('/api/v1/webhooks/logs', (_req: ApiRequest, res: Response) => {
    webhookLogs.length = 0;
    res.json({ ok: true });
  });

  // Catch-all JSON 404 for unknown /api/v1 routes
  app.use('/api/v1', (req: ApiRequest, res: Response) => {
    sendApiError(
      req,
      res,
      404,
      'ENDPOINT_NOT_FOUND',
      `No REST API route matches ${req.method} /api/v1${req.path}. Check GET /api/v1/openapi.json for available endpoints.`
    );
  });

  // ---- Evidence Studio images: saved, listed, attached to a return, deleted (see src/server/evidenceImages.ts)
  const evidenceActor = (req: Request, res: Response, need: 'view' | 'edit') => {
    res.setHeader('Cache-Control', 'no-store');
    const secFetchSite = req.header('sec-fetch-site');
    if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
      res.status(403).json({ ok: false, error: 'Cross-origin request is forbidden.' });
      return null;
    }
    if (req.method !== 'GET' && req.header('x-requested-with') !== 'ReturnsFraudConsole') {
      res.status(403).json({ ok: false, error: 'Missing required console request header.' });
      return null;
    }
    const actor = authenticateBearerToken(extractBearerToken(req.header('authorization')));
    if (!actor) {
      res.status(401).json({ ok: false, error: 'Authentication required.' });
      return null;
    }
    const allowed =
      need === 'edit'
        ? authorizePermission(actor, 'images:use')
        : authorizePermission(actor, 'images:use') || authorizePermission(actor, 'queue:view');
    if (!allowed) {
      res.status(403).json({ ok: false, error: 'Your role cannot use evidence images.' });
      return null;
    }
    const scope: EvidenceScope =
      isPlatformAdminActor(actor)
        ? { allShops: true, shop: null }
        : { allShops: false, shop: normalizeShopId(actor.storeId) || null };
    // Someone without a shop sees nothing (not even returns that have no shop).
    if (!scope.allShops && !scope.shop) {
      res.status(403).json({ ok: false, error: 'No shop is assigned to your account yet. Ask the administrator.' });
      return null;
    }
    return { actor, scope };
  };
  // A return in the saved queue that this person may act on, and its shop.
  const evidenceReturn = (scope: EvidenceScope, requestId: string): { ok: true; merchantId: string | null } | { ok: false; error: string } => {
    const queued = workspaceItems.get(`queue_return:${requestId}`)?.data as { request?: { merchant_id?: string } } | undefined;
    if (!queued?.request) return { ok: false, error: `Return ${requestId} is not in the saved queue.` };
    const shop = (queued.request.merchant_id ?? '').trim().toLowerCase() || null;
    if (!scope.allShops && shop !== scope.shop) return { ok: false, error: 'This return belongs to another shop.' };
    return { ok: true, merchantId: shop };
  };
  const evidenceAudit = (actor: AuthenticatedUser, action: 'evidence_image_saved' | 'evidence_image_deleted', id: string, summary: string) =>
    recordRbacAudit({ actorUid: actor.uid, actorUserId: actor.userId, actorRole: actor.role, action, targetId: id, summary: summary.slice(0, 240) });
  const ID_OK = /^img_[a-f0-9]{20}$/;
  const REQ_OK = /^[A-Za-z0-9_.:@-]{1,128}$/;

  app.post('/api/evidence-images', express.json({ limit: '9mb' }), async (req: Request, res: Response) => {
    const ctx = evidenceActor(req, res, 'edit');
    if (!ctx) return;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const img = parseImageDataUrl(body.imageDataUrl);
    if (!img.ok) {
      res.status(400).json({ ok: false, error: img.error });
      return;
    }
    let requestId: string | null = null;
    let merchantId: string | null = ctx.scope.shop;
    if (typeof body.requestId === 'string' && body.requestId.trim()) {
      requestId = body.requestId.trim();
      if (!REQ_OK.test(requestId)) {
        res.status(400).json({ ok: false, error: 'Invalid return ID.' });
        return;
      }
      const ret = evidenceReturn(ctx.scope, requestId);
      if (!ret.ok) {
        res.status(400).json({ ok: false, error: ret.error });
        return;
      }
      merchantId = ret.merchantId;
    }
    try {
      const saved = await saveEvidenceImage({
        mime: img.mime,
        bytes: img.bytes,
        merchantId,
        requestId,
        createdBy: ctx.actor.userId,
        prompt: body.prompt,
        mode: body.mode,
        aspectRatio: body.aspectRatio,
        imageSize: body.imageSize,
        model: body.model,
      });
      if (!saved.ok) {
        res.status(saved.status).json({ ok: false, error: saved.error });
        return;
      }
      evidenceAudit(ctx.actor, 'evidence_image_saved', saved.image.id, `Saved evidence image ${saved.image.id}${requestId ? ` on ${requestId}` : ''}`);
      res.status(201).json({ ok: true, image: saved.image });
    } catch (err) {
      log.error('evidence_image_save_failed', { error: err instanceof Error ? err.message : String(err) });
      res.status(500).json({ ok: false, error: 'The image could not be saved.' });
    }
  });

  app.get('/api/evidence-images', async (req: Request, res: Response) => {
    const ctx = evidenceActor(req, res, 'view');
    if (!ctx) return;
    const requestId = typeof req.query.requestId === 'string' && REQ_OK.test(req.query.requestId) ? req.query.requestId : null;
    // Without images:use a person sees only the images attached to a return.
    if (!requestId && !authorizePermission(ctx.actor, 'images:use')) {
      res.status(403).json({ ok: false, error: 'Choose a return to see its images.' });
      return;
    }
    try {
      const images = await listEvidenceImages(ctx.scope, { requestId, limit: Number(req.query.limit) || 100 });
      res.json({ ok: true, images });
    } catch (err) {
      log.error('evidence_image_list_failed', { error: err instanceof Error ? err.message : String(err) });
      res.status(500).json({ ok: false, error: 'Could not load the images.' });
    }
  });

  app.get('/api/evidence-images/:id/file', async (req: Request, res: Response) => {
    const ctx = evidenceActor(req, res, 'view');
    if (!ctx) return;
    const id = String(req.params.id);
    if (!ID_OK.test(id)) {
      res.status(400).json({ ok: false, error: 'Invalid image ID.' });
      return;
    }
    try {
      const meta = await getEvidenceImageMeta(ctx.scope, id);
      if (!meta || (!meta.requestId && !authorizePermission(ctx.actor, 'images:use'))) {
        res.status(404).json({ ok: false, error: 'Image not found.' });
        return;
      }
      const file = await getEvidenceImageFile(ctx.scope, id);
      if (!file) {
        res.status(404).json({ ok: false, error: 'Image not found.' });
        return;
      }
      res.setHeader('Content-Type', file.mime);
      res.setHeader('Content-Length', String(file.bytes.length));
      res.setHeader('Cache-Control', 'private, max-age=3600');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Disposition', `inline; filename="${id}.${file.mime.split('/')[1]}"`);
      res.end(file.bytes);
    } catch (err) {
      log.error('evidence_image_file_failed', { error: err instanceof Error ? err.message : String(err) });
      res.status(500).json({ ok: false, error: 'Could not load the image.' });
    }
  });

  app.patch('/api/evidence-images/:id', express.json({ limit: '4kb' }), async (req: Request, res: Response) => {
    const ctx = evidenceActor(req, res, 'edit');
    if (!ctx) return;
    const id = String(req.params.id);
    if (!ID_OK.test(id)) {
      res.status(400).json({ ok: false, error: 'Invalid image ID.' });
      return;
    }
    const raw = (req.body ?? {}) as { requestId?: unknown };
    let requestId: string | null = null;
    let merchantId: string | null = null;
    if (typeof raw.requestId === 'string' && raw.requestId.trim()) {
      requestId = raw.requestId.trim();
      if (!REQ_OK.test(requestId)) {
        res.status(400).json({ ok: false, error: 'Invalid return ID.' });
        return;
      }
      const ret = evidenceReturn(ctx.scope, requestId);
      if (!ret.ok) {
        res.status(400).json({ ok: false, error: ret.error });
        return;
      }
      merchantId = ret.merchantId;
    } else if (raw.requestId !== null) {
      res.status(400).json({ ok: false, error: 'Send requestId (a return ID) or null to detach.' });
      return;
    }
    try {
      const image = await attachEvidenceImage(ctx.scope, id, requestId, merchantId);
      if (!image) {
        res.status(404).json({ ok: false, error: 'Image not found.' });
        return;
      }
      evidenceAudit(ctx.actor, 'evidence_image_saved', id, requestId ? `Attached evidence image ${id} to ${requestId}` : `Detached evidence image ${id}`);
      res.json({ ok: true, image });
    } catch (err) {
      log.error('evidence_image_attach_failed', { error: err instanceof Error ? err.message : String(err) });
      res.status(500).json({ ok: false, error: 'Could not update the image.' });
    }
  });

  app.delete('/api/evidence-images/:id', async (req: Request, res: Response) => {
    const ctx = evidenceActor(req, res, 'edit');
    if (!ctx) return;
    const id = String(req.params.id);
    if (!ID_OK.test(id)) {
      res.status(400).json({ ok: false, error: 'Invalid image ID.' });
      return;
    }
    try {
      const meta = await getEvidenceImageMeta(ctx.scope, id);
      if (!meta) {
        res.status(404).json({ ok: false, error: 'Image not found.' });
        return;
      }
      if (!isPlatformAdminActor(ctx.actor) && meta.createdBy !== ctx.actor.userId) {
        res.status(403).json({ ok: false, error: 'Only the person who saved it or the administrator can delete this image.' });
        return;
      }
      await deleteEvidenceImage(ctx.scope, id);
      evidenceAudit(ctx.actor, 'evidence_image_deleted', id, `Deleted evidence image ${id}${meta.requestId ? ` (was on ${meta.requestId})` : ''}`);
      res.json({ ok: true });
    } catch (err) {
      log.error('evidence_image_delete_failed', { error: err instanceof Error ? err.message : String(err) });
      res.status(500).json({ ok: false, error: 'Could not delete the image.' });
    }
  });

  // Server-Side Image Creation & Editing Route (low-cost model for 1K, larger model for 2K/4K; see pickImageModel)
  app.post('/api/images/generate', async (req: Request, res: Response) => {
    let imageModel = IMAGE_MODEL;
    // Big images (2K / 4K) take 25-60 s, longer than Heroku's 30 s wait for the first byte. While the model
    // works, the answer is started early and a space is sent every 10 s to keep the connection open (spaces
    // before JSON are allowed). Once started the HTTP status cannot change, so the result carries it instead
    // and the page reads "error" from the body.
    let keepAlive: ReturnType<typeof setInterval> | null = null;
    const startKeepAlive = () => {
      res.status(200);
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.write(' ');
      keepAlive = setInterval(() => res.write(' '), 10_000);
    };
    let reservation: ImageReservation | null = null;
    const send = (status: number, payload: Record<string, unknown>) => {
      // No image was made, so the day's units are given back.
      if (status >= 400) releaseImageUnits(reservation);
      reservation = null;
      if (keepAlive) clearInterval(keepAlive);
      keepAlive = null;
      if (res.headersSent) {
        res.end(JSON.stringify(status >= 400 ? { ...payload, http_status: status } : payload));
      } else {
        res.status(status).json(payload);
      }
    };
    res.on('close', () => {
      if (keepAlive) clearInterval(keepAlive);
    });
    try {
      const ai = createGeminiClient();
      if (!ai) {
        res.status(503).json({
          error:
            'Gemini API key is not configured on the server. Please select an API key in Settings > Secrets.',
        });
        return;
      }

      const body = req.body as {
        prompt?: unknown;
        aspectRatio?: unknown;
        imageSize?: unknown;
        sourceImage?: { data?: unknown; mimeType?: unknown } | null;
      };

      const prompt = typeof body?.prompt === 'string' ? body.prompt.trim() : '';
      if (!prompt || prompt.length > 2000) {
        res.status(400).json({
          error: 'Prompt is required and must be between 1 and 2,000 characters.',
        });
        return;
      }

      const hasSourceImage = Boolean(body?.sourceImage && typeof body.sourceImage === 'object');
      const hardened = buildHardenedImageGenerationRequest({
        rawPrompt: prompt,
        hasSourceImage,
        nonce: crypto.randomBytes(6).toString('hex'),
      });
      if (!hardened.ok) {
        res.status(400).json({
          error: hardened.error,
          error_code: 'PROMPT_INJECTION_BLOCKED',
          blocked_categories: Array.from(new Set(hardened.matches.map((m) => m.category))),
        });
        return;
      }

      const aspectRatio =
        typeof body?.aspectRatio === 'string' && ALLOWED_ASPECT_RATIOS.has(body.aspectRatio)
          ? body.aspectRatio
          : '1:1';

      const imageSize =
        typeof body?.imageSize === 'string' && ALLOWED_IMAGE_SIZES.has(body.imageSize)
          ? body.imageSize
          : '1K';
      imageModel = pickImageModel(imageSize, aspectRatio);

      const parts: Array<
        | { text: string }
        | { inlineData: { data: string; mimeType: string } }
      > = [];

      if (hasSourceImage && body?.sourceImage) {
        const mimeType =
          typeof body.sourceImage.mimeType === 'string'
            ? body.sourceImage.mimeType.trim().toLowerCase()
            : '';
        const rawData =
          typeof body.sourceImage.data === 'string' ? body.sourceImage.data.trim() : '';

        if (!ALLOWED_IMAGE_MIMES.has(mimeType)) {
          res.status(400).json({
            error: 'Unsupported source image format. Please upload PNG, JPEG, or WebP.',
          });
          return;
        }
        if (!rawData || rawData.length > 14_000_000) {
          res.status(400).json({
            error: 'Source image is empty or exceeds the 10 MB upload limit.',
          });
          return;
        }
        const cleanBase64 = rawData.replace(/^data:[^;]+;base64,/, '').replace(/\s+/g, '');
        if (!cleanBase64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(cleanBase64)) {
          res.status(400).json({
            error: 'Source image payload must be valid base64-encoded image data.',
          });
          return;
        }
        parts.push({
          inlineData: {
            data: cleanBase64,
            mimeType,
          },
        });
      }

      parts.push({ text: hardened.wrappedUserPrompt });

      // Daily image limits (per person, per shop, whole app). Bigger sizes count more.
      {
        const imgActor = authenticateBearerToken(extractBearerToken(req.header('authorization')));
        if (!imgActor) {
          res.status(401).json({ error: 'Session expired. Please sign in again.' });
          return;
        }
        const taken = reserveImageUnits({
          userId: imgActor.userId,
          shopId: imgActor.storeId ?? null,
          isAdmin: isPlatformAdminActor(imgActor),
          units: imageUnits(imageSize),
        });
        if (!taken.ok) {
          res.status(429).json({ error: taken.error, error_code: 'IMAGE_DAILY_LIMIT' });
          return;
        }
        reservation = taken.reservation;
      }
      startKeepAlive();
      const response = await ai.models.generateContent({
        model: imageModel,
        // Vertex AI needs the role on every message; the Gemini API accepts it too.
        contents: [{ role: 'user', parts }],
        config: {
          systemInstruction: hardened.systemInstruction,
          imageConfig: {
            aspectRatio,
            imageSize,
          },
        },
      });

      let imageDataUrl: string | null = null;
      let outputMime = 'image/png';
      const textParts: string[] = [];

      const responseParts = response.candidates?.[0]?.content?.parts ?? [];
      for (const part of responseParts) {
        if (part.inlineData?.data && !imageDataUrl) {
          const safeImg = buildSafeImageDataUrl(
            part.inlineData.mimeType,
            part.inlineData.data,
            ALLOWED_IMAGE_MIMES
          );
          if (!safeImg.ok) {
            send(502, { error: safeImg.error });
            return;
          }
          outputMime = safeImg.mimeType;
          imageDataUrl = safeImg.dataUrl;
        } else if (part.text) {
          textParts.push(part.text);
        }
      }

      const safeTextResponse = sanitizeModelTextOutput(textParts.join('\n'));

      if (!imageDataUrl) {
        send(502, {
          error:
            safeTextResponse ||
            'The model did not return an image. Try adjusting your prompt and submitting again.',
        });
        return;
      }

      send(200, {
        imageDataUrl,
        mimeType: outputMime,
        textResponse: safeTextResponse,
        model: imageModel,
        aspectRatio,
        imageSize,
      });
    } catch (err: unknown) {
      const failure = describeGeminiError(err, {
        feature: 'image generation',
        model: imageModel,
        apiVersion: GEMINI_API_VERSION,
        secrets: [process.env.GEMINI_API_KEY ?? ''],
      });
      log.error('ai_image_failed', { detail: failure.logLine });
      send(failure.httpStatus, { error: failure.userMessage, error_code: failure.kind });
    }
  });

  // File access policy: only the web app itself may be fetched by URL. Server code,
  // configuration, documents, test data, version history and secrets are never served,
  // however the path is written (encoded dots, double slashes, upper case ...).
  const BLOCKED_PATH =
    /^\/(server\.ts|package(-lock)?\.json|tsconfig[^/]*|vite\.config\.[^/]*|eslint\.config\.[^/]*|\.[^/]*|audit-[^/]*|scripts(\/|$)|tests?(\/|$)|data(\/|$)|docs?(\/|$)|backups?(\/|$)|src\/server(\/|$)|node_modules\/(?!\.vite\/)|dist\/[^?]*\.map)/i;
  const BLOCKED_EXT = /\.(md|mdx|docx?|xlsx?|tsv|csv|mjs|cjs|sql|log|pem|key|crt|p12|bak|env|ya?ml|toml|lock)$/i;
  app.use((req: Request, res: Response, next: NextFunction) => {
    let decoded = req.path;
    try {
      for (let i = 0; i < 3; i += 1) {
        const next2 = decodeURIComponent(decoded);
        if (next2 === decoded) break;
        decoded = next2;
      }
    } catch {
      res.status(400).send('Bad request');
      return;
    }
    const normalized = path.posix.normalize(decoded.replace(/\\/g, '/').replace(/\/{2,}/g, '/'));
    if (
      decoded.includes('\0') ||
      normalized.split('/').includes('..') ||
      BLOCKED_PATH.test(normalized) ||
      (!normalized.startsWith('/api/') && BLOCKED_EXT.test(normalized))
    ) {
      res.status(404).send('Not found');
      return;
    }
    next();
  });

  // Public Privacy Policy and Terms of Service (needed to publish the Google sign-in screen).
  registerLegalPages(app);

  // =========================================================================
  // EMAIL REPORTS (REPORT-01): scheduled reports are sent by the server and every attempt is logged.
  // =========================================================================
  const reportDeps: SchedulerDeps = {
    listTemplates: () =>
      Array.from(workspaceItems.values())
        .filter((w) => w.kind === 'email_report_template')
        .map((w) => ({ ...(w.data as EmailReportTemplate), shopId: itemShop(w) })),
    listLog: () =>
      Array.from(workspaceItems.values())
        .filter((w) => w.kind === 'email_dispatch_log')
        .map((w) => ({ ...(w.data as ReportDispatchLogEntry), shopId: itemShop(w) })),
    addLog: (entry, shopId) => {
      const key = shopId === null ? `email_dispatch_log:${entry.id}` : `email_dispatch_log:${shopId}:${entry.id}`;
      const now = new Date().toISOString();
      workspaceItems.set(key, {
        key,
        shopId,
        kind: 'email_dispatch_log',
        id: entry.id,
        ownerUserId: 'system',
        data: entry,
        createdAt: now,
        updatedAt: now,
      });
      const logs = Array.from(workspaceItems.values()).filter((w) => w.kind === 'email_dispatch_log');
      if (logs.length > 400) {
        logs.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
        for (const old of logs.slice(0, logs.length - 400)) workspaceItems.delete(old.key);
      }
    },
    loadRows: async (sinceIso, shopId) =>
      decisionLedger
        .filter((d) => d.scored_at >= sinceIso && d.request && d.decision && canSeeShop(shopId, d.request.merchant_id))
        .map((d) => ({ request: d.request, decision: d.decision })),
    getConfig: () => activePolicy,
  };

  app.use('/api/email-reports', express.json({ limit: '16kb' }));
  app.post('/api/email-reports/send', async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const secFetchSite = req.header('sec-fetch-site');
    if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
      res.status(403).json({ ok: false, error: 'Cross-origin access is forbidden.' });
      return;
    }
    const actor = authenticateBearerToken(extractBearerToken(req.header('authorization')));
    if (!actor) {
      res.status(401).json({ ok: false, error: 'Authentication required.' });
      return;
    }
    if (!authorizePermission(actor, 'email_reports:manage_templates')) {
      res.status(403).json({ ok: false, error: 'You do not have permission to send reports.' });
      return;
    }
    const id = String((req.body as Record<string, unknown> | undefined)?.templateId ?? '');
    const limit = shopLimitOf(actor);
    const template = reportDeps.listTemplates().find((t) => t.id === id && (limit === null || (limit !== '' && t.shopId === limit)));
    if (!template) {
      res.status(404).json({ ok: false, error: 'Save the template first, then send it.' });
      return;
    }
    const entry = await sendReportNow(reportDeps, template, 'manual');
    res.status(entry.status === 'sent' ? 200 : 502).json({ ok: entry.status === 'sent', entry });
  });
  if (process.env.REPORT_SCHEDULER !== 'off') startReportScheduler(reportDeps);
  void runSchedulerTick;


  // Frontend serving: Vite middleware in development, static dist in production
  if (process.env.NODE_ENV !== 'production') {
    process.env.DISABLE_HMR = 'true';
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
        fs: { strict: true, deny: ['.env', '.env.*', '*.{crt,pem,key}', '**/.git/**', 'server.ts', 'src/server/**', 'audit-*/**', 'package*.json'] },
      },
      appType: 'spa',
    });
    // HMR WebSockets are disabled in this environment; serve a WebSocket-free
    // /@vite/client module that preserves dev CSS injection and module helpers
    // without attempting a failing WebSocket connection to port 24678.
    app.get('/@vite/client', (_req: Request, res: Response) => {
      res.type('application/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache');
      res.send(`
const sheetsMap = new Map();
const linkSheetsMap = new Map();
if (typeof document !== 'undefined') {
  document.querySelectorAll('style[data-vite-dev-id]').forEach((el) => {
    const id = el.getAttribute('data-vite-dev-id');
    if (id) sheetsMap.set(id, el);
  });
  document.querySelectorAll('link[rel="stylesheet"][data-vite-dev-id]').forEach((el) => {
    const id = el.getAttribute('data-vite-dev-id');
    if (id) linkSheetsMap.set(id, el);
  });
}
export function updateStyle(id, content) {
  if (typeof document === 'undefined' || linkSheetsMap.has(id)) return;
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    style.textContent = content;
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  } else if (style.textContent !== content) {
    style.textContent = content;
  }
}
export function removeStyle(id) {
  if (typeof document === 'undefined') return;
  const style = sheetsMap.get(id);
  if (style) {
    style.remove();
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  const data = {};
  return {
    data,
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    decline() {},
    invalidate() {},
    on() {},
    off() {},
    send() {},
  };
}
export function injectQuery(url, queryToInject) {
  if (url[0] !== '.' && url[0] !== '/') return url;
  const pathname = url.replace(/[?#].*$/, '');
  const { search, hash } = new URL(url, 'http://vite.dev');
  return pathname + '?' + queryToInject + (search ? '&' + search.slice(1) : '') + (hash || '');
}
export class ErrorOverlay extends (typeof HTMLElement !== 'undefined' ? HTMLElement : Object) {}
`);
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found. Run npm run build first.');
      }
    });
  }

  // Last-resort error handler: never show stack traces or file paths to the caller.
  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    const status =
      typeof (err as { status?: unknown })?.status === 'number' ? (err as { status: number }).status : 500;
    const safeStatus = status >= 400 && status < 600 ? status : 500;
    const errorId = `err_${crypto.randomBytes(5).toString('hex')}`;
    if (safeStatus >= 500) {
      log.error('unhandled_error', { error_id: errorId, method: _req.method, path: _req.path, error: err });
    }
    res.status(safeStatus).json({
      ok: false,
      ...(safeStatus >= 500 ? { error_id: errorId } : {}),
      error:
        safeStatus === 400
          ? 'Malformed request.'
          : safeStatus === 413
            ? 'Request body is too large.'
            : safeStatus >= 500
              ? 'Internal server error.'
              : 'Request failed.',
    });
  });

  // CODE-02: alerts go to the log, to ALERT_WEBHOOK_URL (if set) and by email to the administrator (if mail is set up).
  setAlertSender((subject, text) => {
    if (isMailConfigured() && ALL_ADMIN_EMAILS_TO) {
      void sendEmail({ to: ALL_ADMIN_EMAILS_TO, subject: `[Returns Fraud Agent] ${subject}`, text });
    }
  });
  process.on('unhandledRejection', (reason) => {
    log.error('unhandled_rejection', { error: reason });
    sendAlert('unhandled_rejection', reason instanceof Error ? reason.message : String(reason));
  });
  process.on('uncaughtException', (err) => {
    log.error('uncaught_exception', { error: err });
    sendAlert('uncaught_exception', err.message);
    setTimeout(() => process.exit(1), 1500); // the process manager restarts it
  });

  // API-07: on a developer laptop the server listens on the laptop only. Set HOST=0.0.0.0 to open it to the
  // network on purpose. In production it listens on all addresses (it sits behind the hosting platform).
  // Payment reminder and block emails: shortly after start, then every 6 hours.
  const paymentNotices = () => void runPaymentNotices().catch((err) => log.error('payment_notices_failed', { error: err }));
  setTimeout(paymentNotices, 60_000).unref();
  setInterval(paymentNotices, 6 * 60 * 60_000).unref();

  const host = (process.env.HOST ?? '').trim() || (isProduction ? '0.0.0.0' : '127.0.0.1');
  app.listen(port, host, () => {
    log.info('server_started', { port, host, node: process.version });
  });
}

startServer().catch((err) => {
  log.error('server_start_failed', { error: err });
  process.exit(1);
});
