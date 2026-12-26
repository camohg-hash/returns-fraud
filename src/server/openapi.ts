import { DEFAULT_RULE_CONFIG, SIGNAL_METADATA } from '../engine/models.ts';
import type { SignalName } from '../engine/models.ts';

export function buildOpenApiSpec(baseUrl: string) {
  const signalNames = Object.keys(SIGNAL_METADATA) as SignalName[];

  return {
    openapi: '3.1.0',
    info: {
      title: 'Returns Fraud Agent REST API',
      version: '1.1.0',
      description:
        'Deterministic, rules-based returns fraud, return abuse, and refund fraud scoring API designed for integration with any custom Returns Management System (RMS), OMS, ERP, or warehouse workflow.',
    },
    servers: [
      {
        url: `${baseUrl.replace(/\/+$/, '')}/api/v1`,
        description: 'Active Returns Fraud Agent API Server',
      },
    ],
    tags: [
      { name: 'Event Hub', description: 'Unified multi-system return event ingestion and live SSE stream' },
      { name: 'Scoring', description: 'Synchronous single and batch return risk evaluation' },
      { name: 'Decisions', description: 'Audit ledger for previously scored return decisions' },
      { name: 'Policy & Signals', description: 'Scoring thresholds, signal catalog, and weight management' },
      { name: 'Webhooks', description: 'Event-driven RMS webhook ingestion and delivery logs' },
      { name: 'Discovery', description: 'Service health and OpenAPI specification' },
    ],
    components: {
      securitySchemes: {
        BearerAuth: {
          type: 'http',
          scheme: 'bearer',
          description:
            'Optional API key passed as Authorization: Bearer <FRAUD_AGENT_API_KEY>. Enforced automatically when FRAUD_AGENT_API_KEY is configured on the server.',
        },
        ApiKeyHeader: {
          type: 'apiKey',
          in: 'header',
          name: 'X-API-Key',
          description: 'Alternative header for passing FRAUD_AGENT_API_KEY.',
        },
        WebhookSignature: {
          type: 'apiKey',
          in: 'header',
          name: 'X-Webhook-Signature',
          description: 'HMAC-SHA256 hex digest (sha256=<hex>) computed with RMS_WEBHOOK_SECRET over raw JSON body.',
        },
      },
      schemas: {
        Customer: {
          type: 'object',
          required: [
            'customer_id',
            'email',
            'account_created',
            'lifetime_orders',
            'lifetime_returns',
            'prior_fraud_flags',
          ],
          properties: {
            customer_id: { type: 'string', example: 'C-2041' },
            email: { type: 'string', format: 'email', example: 'buyer@example.com' },
            account_created: { type: 'string', format: 'date-time', example: '2024-03-15T00:00:00Z' },
            lifetime_orders: { type: 'integer', minimum: 0, example: 12 },
            lifetime_returns: { type: 'integer', minimum: 0, example: 2 },
            prior_fraud_flags: { type: 'integer', minimum: 0, example: 0 },
            loyalty_tier: { type: 'string', example: 'standard' },
            linked_accounts_count: { type: 'integer', minimum: 1, example: 1 },
            device_fingerprint: { type: 'string', example: 'fp_98a7c12d' },
            prior_chargebacks: { type: 'integer', minimum: 0, example: 0 },
            prior_late_returns: { type: 'integer', minimum: 0, example: 0 },
            prior_instant_refund_defaults: { type: 'integer', minimum: 0, example: 0 },
          },
        },
        Item: {
          type: 'object',
          required: ['sku', 'name', 'category', 'unit_price'],
          properties: {
            sku: { type: 'string', example: 'EL-900' },
            name: { type: 'string', example: 'Pro Wireless Headphones' },
            category: { type: 'string', example: 'electronics' },
            unit_price: { type: 'number', minimum: 0, example: 349.99 },
            quantity: { type: 'integer', minimum: 1, default: 1, example: 1 },
          },
        },
        ReturnRequest: {
          type: 'object',
          required: [
            'request_id',
            'customer',
            'items',
            'order_date',
            'return_date',
            'reason',
            'opened',
            'original_packaging',
          ],
          properties: {
            request_id: { type: 'string', example: 'RMA-2026-8841' },
            customer: { $ref: '#/components/schemas/Customer' },
            items: {
              type: 'array',
              minItems: 1,
              items: { $ref: '#/components/schemas/Item' },
            },
            order_date: { type: 'string', format: 'date-time', example: '2026-11-10T00:00:00Z' },
            return_date: { type: 'string', format: 'date-time', example: '2026-11-18T00:00:00Z' },
            reason: {
              type: 'string',
              example: 'changed_mind',
              description:
                'Canonical reason such as changed_mind, defective, damaged, not_as_described, wrong_size, wardrobing, empty_box, or counterfeit_swap.',
            },
            opened: { type: 'boolean', example: false },
            original_packaging: { type: 'boolean', example: true },
            tags_removed: { type: 'boolean', example: false },
            wear_detected: { type: 'boolean', example: false },
            bracketing_variant_count: { type: 'integer', minimum: 1, example: 1 },
            policy_window_days: { type: 'integer', minimum: 1, default: 30, example: 30 },
            original_payment_method: { type: 'string', example: 'credit_card' },
            refund_method: { type: 'string', example: 'credit_card' },
            carrier_weight_discrepancy_pct: { type: 'number', minimum: 0, maximum: 100, example: 0 },
            ftid_scan_anomaly: { type: 'boolean', example: false },
            active_chargeback_dispute: { type: 'boolean', example: false },
            instant_refund_requested: { type: 'boolean', example: false },
            carrier_verified_drop: { type: 'boolean', example: true },
            promo_arbitrage_detected: { type: 'boolean', example: false },
          },
        },
        Signal: {
          type: 'object',
          properties: {
            name: { type: 'string', enum: signalNames },
            domain: { type: 'string', enum: ['core', 'return_abuse', 'refund_fraud'] },
            points: { type: 'number' },
            detail: { type: 'string' },
          },
        },
        ReasonCode: {
          type: 'object',
          properties: {
            code: { type: 'string', example: 'DEN-201' },
            category: { type: 'string', enum: ['approve', 'review', 'deny', 'escalate'] },
            label: { type: 'string', example: 'Severe Prior Fraud History' },
            description: { type: 'string' },
          },
        },
        Decision: {
          type: 'object',
          properties: {
            request_id: { type: 'string' },
            action: { type: 'string', enum: ['approve', 'manual_review', 'deny'] },
            reason_code: { $ref: '#/components/schemas/ReasonCode' },
            escalation_code: {
              oneOf: [{ $ref: '#/components/schemas/ReasonCode' }, { type: 'null' }],
            },
            reason_codes: {
              type: 'array',
              items: { $ref: '#/components/schemas/ReasonCode' },
            },
            automated_abuse_enforcement: {
              type: 'object',
              properties: {
                enabled: { type: 'boolean' },
                triggered: { type: 'boolean' },
                bypassed_manual_review: { type: 'boolean' },
                original_action: { type: 'string', enum: ['approve', 'manual_review', 'deny'] },
                enforced_action: { type: 'string', enum: ['approve', 'manual_review', 'deny'] },
                matched_signals: { type: 'array', items: { type: 'string' } },
                summary: { type: 'string' },
              },
            },
            automated_mitigations: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  rule_id: { type: 'string' },
                  rule_name: { type: 'string' },
                  action_type: {
                    type: 'string',
                    enum: [
                      'restocking_delay',
                      'partial_refund',
                      'store_credit_only',
                      'require_warehouse_qc',
                      'restrict_original_rail',
                      'disable_instant_refund',
                      'block_and_auto_deny',
                    ],
                  },
                  action_label: { type: 'string' },
                  scenario_summary: { type: 'string' },
                  execution_detail: { type: 'string' },
                  bypassed_manual_review: { type: 'boolean' },
                  restocking_delay_days: { type: 'integer' },
                  partial_refund_pct: { type: 'integer' },
                  adjusted_refund_amount: { type: 'number' },
                },
              },
            },
            abuse_alert_routes: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  team: { type: 'string', enum: ['customer_service', 'fraud_operations'] },
                  team_label: { type: 'string' },
                  severity: { type: 'string', enum: ['medium', 'high', 'critical'] },
                  channel: { type: 'string' },
                  recipients: { type: 'array', items: { type: 'string' } },
                  matched_signals: { type: 'array', items: { type: 'string' } },
                  playbook_guidance: { type: 'string' },
                  summary: { type: 'string' },
                },
              },
            },
            risk_score: { type: 'number', minimum: 0, maximum: 100 },
            raw_score: { type: 'number', minimum: 0 },
            total_value: { type: 'number', minimum: 0 },
            domain_scores: {
              type: 'object',
              properties: {
                core: { type: 'number' },
                return_abuse: { type: 'number' },
                refund_fraud: { type: 'number' },
              },
            },
            recommended_refund_gate: {
              type: 'string',
              enum: ['release_instant', 'hold_until_warehouse_qc', 'block_and_escalate'],
            },
            signals: { type: 'array', items: { $ref: '#/components/schemas/Signal' } },
            intake_notes: { type: 'array', items: { type: 'string' } },
          },
        },
        RuleConfig: {
          type: 'object',
          properties: {
            manualReviewThreshold: { type: 'number', default: DEFAULT_RULE_CONFIG.manualReviewThreshold },
            denyThreshold: { type: 'number', default: DEFAULT_RULE_CONFIG.denyThreshold },
            highValueThreshold: { type: 'number', default: DEFAULT_RULE_CONFIG.highValueThreshold },
            serialSwapMinPrice: { type: 'number', default: DEFAULT_RULE_CONFIG.serialSwapMinPrice },
            returnAbuseAutomation: {
              type: 'object',
              properties: {
                enabled: { type: 'boolean', default: true },
                autoDenyMinAbusePoints: { type: 'number', default: 20 },
                autoDenyMinCompositeScore: { type: 'number', default: 35 },
                autoDenySignals: { type: 'array', items: { type: 'string' } },
                autoBlockRefundPayout: { type: 'boolean', default: true },
              },
            },
            automatedMitigations: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  id: { type: 'string' },
                  name: { type: 'string' },
                  enabled: { type: 'boolean' },
                  triggerType: { type: 'string', enum: ['signal', 'domain', 'risk_band'] },
                  signal: { type: 'string' },
                  domain: { type: 'string', enum: ['core', 'return_abuse', 'refund_fraud'] },
                  minRiskScore: { type: 'number' },
                  maxRiskScore: { type: 'number' },
                  actionType: { type: 'string' },
                  restockingDelayDays: { type: 'integer' },
                  partialRefundPct: { type: 'integer' },
                  bypassManualReview: { type: 'boolean' },
                },
              },
            },
            weights: {
              type: 'object',
              additionalProperties: { type: 'number' },
              example: DEFAULT_RULE_CONFIG.weights,
            },
          },
        },
        ErrorResponse: {
          type: 'object',
          properties: {
            error: { type: 'string' },
            error_code: { type: 'string' },
            request_id: { type: 'string' },
          },
        },
      },
    },
    paths: {
      '/systems': {
        get: {
          tags: ['Event Hub'],
          summary: 'List all connected source systems and live ingestion counters',
          security: [{ BearerAuth: [] }, { ApiKeyHeader: [] }],
          responses: {
            '200': { description: 'Registered source systems (Shopify, Loop, Narvar, Returnly, ERP/WMS, POS, Payment Gateway, Carrier Tracking) with live event counts.' },
          },
        },
      },
      '/events': {
        get: {
          tags: ['Event Hub'],
          summary: 'Query unified return event stream history',
          security: [{ BearerAuth: [] }, { ApiKeyHeader: [] }],
          parameters: [
            { name: 'source_system', in: 'query', schema: { type: 'string' } },
            { name: 'action', in: 'query', schema: { type: 'string', enum: ['approve', 'manual_review', 'deny'] } },
            { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 250, default: 50 } },
          ],
          responses: {
            '200': { description: 'Recent unified return events and per-system statistics.' },
          },
        },
        post: {
          tags: ['Event Hub'],
          summary: 'Ingest a return event from any connected system',
          description:
            'Single unified intake endpoint for Shopify, Loop, Narvar, Returnly, ERP/WMS, Retail POS, Payment Gateways, Carrier Tracking, or custom systems. Automatically detects source format, correlates cross-system customer velocity history, scores the return, and broadcasts to live subscribers.',
          security: [{ BearerAuth: [] }, { ApiKeyHeader: [] }, { WebhookSignature: [] }],
          parameters: [
            { name: 'Idempotency-Key', in: 'header', schema: { type: 'string', maxLength: 128 } },
            { name: 'X-Source-System', in: 'header', schema: { type: 'string', maxLength: 60 } },
          ],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    source_system: { type: 'string', example: 'shopify' },
                    event_type: { type: 'string', example: 'returns/request' },
                    event_id: { type: 'string', example: 'evt_2026_001' },
                    payload: { type: 'object' },
                  },
                },
              },
            },
          },
          responses: {
            '200': { description: 'Event normalized, correlated across systems, scored, and broadcast.' },
            '400': { description: 'Invalid event payload.' },
          },
        },
        delete: {
          tags: ['Event Hub'],
          summary: 'Clear unified event stream history and reset per-system counters',
          security: [{ BearerAuth: [] }, { ApiKeyHeader: [] }],
          responses: { '200': { description: 'Event stream cleared.' } },
        },
      },
      '/events/batch': {
        post: {
          tags: ['Event Hub'],
          summary: 'Ingest a heterogeneous multi-system batch of up to 500 return events',
          security: [{ BearerAuth: [] }, { ApiKeyHeader: [] }],
          responses: {
            '200': { description: 'All system events scored and broadcast.' },
          },
        },
      },
      '/events/stream': {
        get: {
          tags: ['Event Hub'],
          summary: 'Real-time Server-Sent Events (SSE) stream of all scored return events',
          security: [{ BearerAuth: [] }, { ApiKeyHeader: [] }],
          responses: {
            '200': { description: 'text/event-stream delivering return_event:scored notifications in real time.' },
          },
        },
      },
      '/alerts/webhooks': {
        get: {
          tags: ['Webhooks'],
          summary: 'List DENY decision email alert webhooks and recent deliveries',
          security: [{ BearerAuth: [] }, { ApiKeyHeader: [] }],
          responses: { '200': { description: 'Configured DENY email webhooks and delivery log.' } },
        },
        post: {
          tags: ['Webhooks'],
          summary: 'Register an HTTPS email alert webhook triggered on DENY decisions',
          security: [{ BearerAuth: [] }, { ApiKeyHeader: [] }],
          responses: { '201': { description: 'DENY email webhook created.' }, '400': { description: 'Validation error.' } },
        },
      },
      '/alerts/webhooks/{id}/test': {
        post: {
          tags: ['Webhooks'],
          summary: 'Send a live test DENY email alert to a configured webhook',
          security: [{ BearerAuth: [] }, { ApiKeyHeader: [] }],
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Test alert delivery status recorded.' } },
        },
      },
      '/alerts/abuse-routing': {
        get: {
          tags: ['Webhooks'],
          summary: 'Get Customer Service & Fraud Operations abuse alert routing config and routed alert inbox',
          security: [{ BearerAuth: [] }, { ApiKeyHeader: [] }],
          responses: { '200': { description: 'Team alert routing configuration and recent routed alerts.' } },
        },
        put: {
          tags: ['Webhooks'],
          summary: 'Update Customer Service & Fraud Operations abuse alert routing configuration',
          security: [{ BearerAuth: [] }, { ApiKeyHeader: [] }],
          responses: { '200': { description: 'Team alert routing updated.' }, '400': { description: 'Validation error.' } },
        },
      },
      '/alerts/abuse-routing/test': {
        post: {
          tags: ['Webhooks'],
          summary: 'Dispatch a test abuse alert to Customer Service and/or Fraud Operations teams',
          security: [{ BearerAuth: [] }, { ApiKeyHeader: [] }],
          responses: { '200': { description: 'Test abuse alert routed.' } },
        },
      },
      '/alerts/webhooks/{id}': {
        patch: {
          tags: ['Webhooks'],
          summary: 'Update a DENY email alert webhook (address, active or paused)',
          security: [{ BearerAuth: [] }, { ApiKeyHeader: [] }],
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Webhook updated.' }, '400': { description: 'Validation error.' }, '404': { description: 'Webhook not found.' } },
        },
        delete: {
          tags: ['Webhooks'],
          summary: 'Delete a DENY email alert webhook',
          security: [{ BearerAuth: [] }, { ApiKeyHeader: [] }],
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Webhook deleted.' }, '404': { description: 'Webhook not found.' } },
        },
      },
      '/alerts/deliveries': {
        delete: {
          tags: ['Webhooks'],
          summary: 'Clear the log of DENY email alert deliveries',
          security: [{ BearerAuth: [] }, { ApiKeyHeader: [] }],
          responses: { '200': { description: 'Delivery log cleared.' } },
        },
      },
      '/alerts/abuse-routing/alerts': {
        delete: {
          tags: ['Webhooks'],
          summary: 'Clear the routed abuse alert inbox',
          security: [{ BearerAuth: [] }, { ApiKeyHeader: [] }],
          responses: { '200': { description: 'Routed alerts cleared.' } },
        },
      },
      '/alerts/abuse-routing/alerts/{id}': {
        patch: {
          tags: ['Webhooks'],
          summary: 'Update one routed abuse alert (for example mark it handled)',
          security: [{ BearerAuth: [] }, { ApiKeyHeader: [] }],
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Alert updated.' }, '404': { description: 'Alert not found.' } },
        },
      },
      '/sandbox-rules': {
        get: {
          tags: ['Policy & Signals'],
          summary: 'Get the sandbox limits (batch size and value caps) applied to every key',
          security: [{ BearerAuth: [] }, { ApiKeyHeader: [] }],
          responses: { '200': { description: 'Active sandbox rules.' } },
        },
        put: {
          tags: ['Policy & Signals'],
          summary: 'Change the sandbox limits (platform key only)',
          security: [{ BearerAuth: [] }, { ApiKeyHeader: [] }],
          responses: { '200': { description: 'Sandbox rules updated.' }, '400': { description: 'Validation error.' } },
        },
      },
      '/warehouse/stock-updates': {
        get: {
          tags: ['Events'],
          summary: 'List the warehouse stock updates received (used by the Ghost Return Monitor)',
          security: [{ BearerAuth: [] }, { ApiKeyHeader: [] }],
          parameters: [{ name: 'limit', in: 'query', required: false, schema: { type: 'integer' } }],
          responses: { '200': { description: 'Stock updates, newest first.' } },
        },
        post: {
          tags: ['Events'],
          summary: 'Send one or many warehouse stock updates ({ updates: [...] }). Duplicates by stock_event_id are ignored',
          security: [{ BearerAuth: [] }, { ApiKeyHeader: [] }],
          responses: { '201': { description: 'Accepted and duplicate counts.' }, '400': { description: 'Validation error with details.' } },
        },
      },
      '/health': {
        get: {
          tags: ['Discovery'],
          summary: 'Public health check (only {"status":"ok"})',
          responses: {
            '200': { description: 'Service is up.' },
          },
        },
      },
      '/health/details': {
        get: {
          tags: ['Discovery'],
          summary: 'Runtime details (Platform Administrator signed in with the 6-digit code)',
          security: [{ BearerAuth: [] }, { ApiKeyHeader: [] }],
          responses: {
            '200': { description: 'Auth mode, policy summary, limits and endpoint list.' },
            '403': { description: 'Administrator sign-in required.' },
          },
        },
      },
      '/openapi.json': {
        get: {
          tags: ['Discovery'],
          summary: 'OpenAPI 3.1.0 specification',
          responses: {
            '200': { description: 'Machine-readable OpenAPI schema for codegen and API clients.' },
          },
        },
      },
      '/returns/score': {
        post: {
          tags: ['Scoring'],
          summary: 'Score a single return request',
          description:
            'Evaluates either a canonical ReturnRequest object or a raw custom RMS payload with a dot-notation field mapping. Supports Idempotency-Key for safe retries.',
          security: [{ BearerAuth: [] }, { ApiKeyHeader: [] }],
          parameters: [
            {
              name: 'Idempotency-Key',
              in: 'header',
              required: true,
              schema: { type: 'string', minLength: 1, maxLength: 128 },
              description: 'Required unique key (one per return). Retries with the same key return the original decision. A request_id that was already scored is refused with 409.',
            },
            {
              name: 'X-RMS-Source',
              in: 'header',
              required: false,
              schema: { type: 'string', maxLength: 60 },
              description: 'Identifier of the calling RMS (e.g. custom-erp, shopify, loop).',
            },
          ],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/ReturnRequest' },
              },
            },
          },
          responses: {
            '200': {
              description: 'Scored return decision with risk score, domain scores, refund payout gate, and routing instruction.',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      decision_id: { type: 'string' },
                      request_id: { type: 'string' },
                      decision: { $ref: '#/components/schemas/Decision' },
                      routing_action: { type: 'string' },
                      cli: { type: 'string' },
                      latency_ms: { type: 'number' },
                    },
                  },
                },
              },
            },
            '400': {
              description: 'Validation error in request payload.',
              content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
            },
            '401': { description: 'Missing or invalid API key.' },
            '402': {
              description:
                "PAYMENT_OVERDUE: the shop's paid period has ended, so the shop is blocked until the next payment is recorded. The message says when it ended and whom to contact.",
              content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
            },
            '429': { description: 'Rate limit exceeded.' },
          },
        },
      },
      '/returns/batch': {
        post: {
          tags: ['Scoring'],
          summary: 'Score a batch of up to 500 return requests',
          security: [{ BearerAuth: [] }, { ApiKeyHeader: [] }],
          parameters: [
            {
              name: 'Idempotency-Key',
              in: 'header',
              required: false,
              schema: { type: 'string', maxLength: 128 },
            },
          ],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    requests: {
                      type: 'array',
                      maxItems: 500,
                      items: { $ref: '#/components/schemas/ReturnRequest' },
                    },
                    config: { $ref: '#/components/schemas/RuleConfig' },
                  },
                },
              },
            },
          },
          responses: {
            '200': { description: 'Batch decisions array, action summary counts, and CLI output.' },
            '400': { description: 'Invalid batch payload or exceeds 500 items.' },
          },
        },
      },
      '/decisions': {
        get: {
          tags: ['Decisions'],
          summary: 'List recent scored decisions',
          security: [{ BearerAuth: [] }, { ApiKeyHeader: [] }],
          parameters: [
            {
              name: 'action',
              in: 'query',
              schema: { type: 'string', enum: ['approve', 'manual_review', 'deny'] },
            },
            {
              name: 'domain',
              in: 'query',
              schema: { type: 'string', enum: ['core', 'return_abuse', 'refund_fraud'] },
            },
            {
              name: 'request_ids',
              in: 'query',
              description: 'Comma-separated return IDs (up to 200): only the saved decisions for these returns.',
              schema: { type: 'string' },
            },
            {
              name: 'merchant_id',
              in: 'query',
              description: 'Operators only: show one shop\'s decisions, or "unassigned" for returns with no shop. Shop keys always see only their own shop.',
              schema: { type: 'string' },
            },
            {
              name: 'limit',
              in: 'query',
              schema: { type: 'integer', minimum: 1, maximum: 250, default: 50 },
            },
          ],
          responses: {
            '200': { description: 'Recent decision audit ledger entries.' },
          },
        },
        delete: {
          tags: ['Decisions'],
          summary: 'Clear in-memory decision audit ledger',
          security: [{ BearerAuth: [] }, { ApiKeyHeader: [] }],
          responses: {
            '200': { description: 'Ledger cleared.' },
          },
        },
      },
      '/decisions/{id}': {
        get: {
          tags: ['Decisions'],
          summary: 'Lookup a decision by decision_id or request_id',
          security: [{ BearerAuth: [] }, { ApiKeyHeader: [] }],
          parameters: [
            {
              name: 'id',
              in: 'path',
              required: true,
              schema: { type: 'string' },
            },
          ],
          responses: {
            '200': { description: 'Matching decision record.' },
            '404': { description: 'Decision not found.' },
          },
        },
      },
      '/signals': {
        get: {
          tags: ['Policy & Signals'],
          summary: 'List all 18 fraud, return abuse, and refund fraud signals',
          security: [{ BearerAuth: [] }, { ApiKeyHeader: [] }],
          responses: {
            '200': { description: 'Signal definitions, domains, and default weights.' },
          },
        },
      },
      '/policy': {
        get: {
          tags: ['Policy & Signals'],
          summary: 'Get active server-side scoring policy',
          security: [{ BearerAuth: [] }, { ApiKeyHeader: [] }],
          responses: {
            '200': { description: 'Active thresholds and rule weights.' },
          },
        },
        put: {
          tags: ['Policy & Signals'],
          summary: 'Update server-side default scoring policy',
          security: [{ BearerAuth: [] }, { ApiKeyHeader: [] }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/RuleConfig' },
              },
            },
          },
          responses: {
            '200': { description: 'Updated active scoring policy.' },
            '400': { description: 'Invalid threshold or weight values.' },
          },
        },
      },
      '/policy/reset': {
        post: {
          tags: ['Policy & Signals'],
          summary: 'Reset server-side scoring policy to defaults',
          security: [{ BearerAuth: [] }, { ApiKeyHeader: [] }],
          responses: {
            '200': { description: 'Policy reset to default values.' },
          },
        },
      },
      '/webhooks/rms': {
        post: {
          tags: ['Webhooks'],
          summary: 'Universal RMS webhook receiver',
          security: [{ WebhookSignature: [] }, { BearerAuth: [] }],
          responses: {
            '200': { description: 'Webhook normalized, scored, and logged.' },
            '401': { description: 'Invalid X-Webhook-Signature.' },
          },
        },
      },
      '/webhooks/logs': {
        delete: {
          tags: ['Webhooks'],
          summary: 'Clear the log of RMS webhook deliveries',
          security: [{ BearerAuth: [] }, { ApiKeyHeader: [] }],
          responses: { '200': { description: 'Webhook log cleared.' } },
        },
        get: {
          tags: ['Webhooks'],
          summary: 'Retrieve recent RMS webhook deliveries',
          security: [{ BearerAuth: [] }, { ApiKeyHeader: [] }],
          responses: {
            '200': { description: 'Recent webhook delivery entries.' },
          },
        },
      },
      '/rate-limit': {
        get: {
          tags: ['Policy & Signals'],
          summary: 'Get live token-bucket rate limit usage and configuration',
          security: [{ BearerAuth: [] }, { ApiKeyHeader: [] }],
          responses: {
            '200': { description: 'Active throttling configuration, remaining tokens, and per-RMS bucket telemetry.' },
          },
        },
        put: {
          tags: ['Policy & Signals'],
          summary: 'Update request throttling parameters for external RMS integrations',
          security: [{ BearerAuth: [] }, { ApiKeyHeader: [] }],
          responses: {
            '200': { description: 'Updated rate limit configuration and current token bucket status.' },
            '400': { description: 'Invalid rate limit parameters.' },
          },
        },
      },
      '/rate-limit/reset': {
        post: {
          tags: ['Policy & Signals'],
          summary: 'Reset active token buckets or restore default throttling parameters',
          security: [{ BearerAuth: [] }, { ApiKeyHeader: [] }],
          responses: {
            '200': { description: 'Token buckets cleared and optional default throttling restored.' },
          },
        },
      },
    },
  };
}
