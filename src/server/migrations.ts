/**
 * Database schema, as ordered migrations. Each migration runs once, inside a
 * transaction, and is recorded in `schema_migrations`. Never edit a migration
 * that has been applied: add a new one instead.
 */
export interface Migration {
  id: string;
  sql: string;
}

export const MIGRATIONS: Migration[] = [
  {
    id: '001_initial_schema',
    sql: `
      -- Single configuration values (active policy, rate limit, sandbox rules ...)
      CREATE TABLE app_state (
        key        text PRIMARY KEY,
        data       jsonb NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now()
      );

      -- Accounts (password hashes and authenticator secrets live here, never in the browser)
      CREATE TABLE accounts (
        id         text PRIMARY KEY,           -- user_id
        seq        bigserial,
        data       jsonb NOT NULL,
        uid        text,
        email      text,
        role       text,
        status     text,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX accounts_uid_idx ON accounts (uid);
      CREATE INDEX accounts_email_idx ON accounts (lower(email));

      CREATE TABLE merchant_onboardings (
        id         text PRIMARY KEY,
        seq        bigserial,
        data       jsonb NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );

      -- Signed-out sessions, kept until they would have expired anyway
      CREATE TABLE revoked_tokens (
        id         text PRIMARY KEY,           -- session id (jti)
        seq        bigserial,
        data       jsonb NOT NULL,
        expires_at timestamptz NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE rbac_audit (
        id            text PRIMARY KEY,        -- event id
        seq           bigserial,
        data          jsonb NOT NULL,
        actor_user_id text,
        action        text,
        created_at    timestamptz NOT NULL DEFAULT now(),
        updated_at    timestamptz NOT NULL DEFAULT now()
      );

      -- Shops and their API keys (key hashes only; the plain key is shown once)
      CREATE TABLE tenants (
        id         text PRIMARY KEY,           -- merchant id
        seq        bigserial,
        data       jsonb NOT NULL,
        slug       text,
        status     text,
        plan_tier  text,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE UNIQUE INDEX tenants_slug_idx ON tenants (slug);

      -- Decision ledger: one row per scored return
      CREATE TABLE decisions (
        id          text PRIMARY KEY,          -- decision id
        seq         bigserial,
        data        jsonb NOT NULL,
        request_id  text,
        merchant_id text,
        source      text,
        action      text,
        risk_score  numeric,
        scored_at   timestamptz,
        created_at  timestamptz NOT NULL DEFAULT now(),
        updated_at  timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX decisions_request_idx ON decisions (request_id);
      CREATE INDEX decisions_merchant_idx ON decisions (merchant_id, scored_at DESC);
      CREATE INDEX decisions_scored_idx ON decisions (scored_at DESC);

      CREATE TABLE return_events (
        id            text PRIMARY KEY,        -- event id
        seq           bigserial,
        data          jsonb NOT NULL,
        source_system text,
        decision_id   text,
        received_at   timestamptz,
        created_at    timestamptz NOT NULL DEFAULT now(),
        updated_at    timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX return_events_received_idx ON return_events (received_at DESC);

      CREATE TABLE webhook_logs (
        id         text PRIMARY KEY,
        seq        bigserial,
        data       jsonb NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );

      -- Saved answers for repeated requests (Idempotency-Key)
      CREATE TABLE idempotency_keys (
        id         text PRIMARY KEY,
        seq        bigserial,
        data       jsonb NOT NULL,
        expires_at timestamptz NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );

      -- Cross-system return history per customer (used by the velocity rules)
      CREATE TABLE customer_history (
        id         text PRIMARY KEY,           -- normalised email / customer id
        seq        bigserial,
        data       jsonb NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE deny_webhooks (
        id         text PRIMARY KEY,
        seq        bigserial,
        data       jsonb NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE alert_deliveries (
        id         text PRIMARY KEY,
        seq        bigserial,
        data       jsonb NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE routed_alerts (
        id         text PRIMARY KEY,
        seq        bigserial,
        data       jsonb NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE sandbox_violations (
        id         text PRIMARY KEY,
        seq        bigserial,
        data       jsonb NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
    `,
  },
  {
    id: '002_notes_and_workspace_items',
    sql: `
      -- Analyst investigation notes (were in Firebase and in server memory)
      CREATE TABLE return_notes (
        id          text PRIMARY KEY,          -- note id
        seq         bigserial,
        data        jsonb NOT NULL,
        request_id  text,
        author_user_id text,
        created_at  timestamptz NOT NULL DEFAULT now(),
        updated_at  timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX return_notes_request_idx ON return_notes (request_id);

      -- Everything the screens used to keep in the browser's localStorage:
      -- rule templates, email report templates and send log, case reviews,
      -- queue overrides and flags, returns added to the queue, usage analytics.
      CREATE TABLE workspace_items (
        id            text PRIMARY KEY,        -- "<kind>:<item id>"
        seq           bigserial,
        data          jsonb NOT NULL,
        kind          text NOT NULL,
        item_id       text NOT NULL,
        owner_user_id text,
        created_at    timestamptz NOT NULL DEFAULT now(),
        updated_at    timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX workspace_items_kind_idx ON workspace_items (kind, updated_at DESC);
    `,
  },
  {
    id: '003_google_sign_in_source',
    sql: `
      -- Google sign-in no longer goes through Firebase: relabel how accounts signed in.
      UPDATE accounts
         SET data = jsonb_set(data, '{authSource}', '"google"')
       WHERE data->>'authSource' IN ('firebase_google', 'firebase_password');
    `,
  },
  {
    id: '004_invitations_and_password_resets',
    sql: `
      -- One-time invitations for new staff. Only a hash of the link token is stored.
      CREATE TABLE invitations (
        id         text PRIMARY KEY,
        seq        bigserial,
        data       jsonb NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      -- One-time password reset links. Only a hash of the link token is stored.
      CREATE TABLE password_resets (
        id         text PRIMARY KEY,
        seq        bigserial,
        data       jsonb NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
    `,
  },
  {
    id: '005_webhook_replay_billing_and_key_expiry',
    sql: `
      -- Ids of signed webhooks already received (replay protection)
      CREATE TABLE webhook_seen (
        id         text PRIMARY KEY,
        seq        bigserial,
        data       jsonb NOT NULL,
        seen_at    timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX webhook_seen_at_idx ON webhook_seen (seen_at);

      -- Manual payment records and plan change history (payments are voided, never deleted)
      CREATE TABLE payments (
        id          text PRIMARY KEY,
        seq         bigserial,
        data        jsonb NOT NULL,
        merchant_id text,
        status      text,
        created_at  timestamptz NOT NULL DEFAULT now(),
        updated_at  timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX payments_merchant_idx ON payments (merchant_id);
      CREATE TABLE plan_changes (
        id          text PRIMARY KEY,
        seq         bigserial,
        data        jsonb NOT NULL,
        merchant_id text,
        created_at  timestamptz NOT NULL DEFAULT now(),
        updated_at  timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX plan_changes_merchant_idx ON plan_changes (merchant_id);
    `,
  },
  {
    id: '006_warehouse_updates_rule_history_report_schedules',
    sql: `
      -- Stock updates sent by the client's warehouse system
      CREATE TABLE warehouse_updates (
        id          text PRIMARY KEY,
        seq         bigserial,
        data        jsonb NOT NULL,
        merchant_id text,
        rma_id      text,
        updated_at_ts timestamptz,
        created_at  timestamptz NOT NULL DEFAULT now(),
        updated_at  timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX warehouse_updates_rma_idx ON warehouse_updates (rma_id);

      -- Who changed which scoring rule, when, old and new value
      CREATE TABLE policy_changes (
        id          text PRIMARY KEY,
        seq         bigserial,
        data        jsonb NOT NULL,
        scope       text NOT NULL,
        changed_at  timestamptz,
        created_at  timestamptz NOT NULL DEFAULT now(),
        updated_at  timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX policy_changes_scope_idx ON policy_changes (scope, seq DESC);
    `,
  },
  {
    id: '007_evidence_images',
    sql: `
      -- Images made in Evidence Studio, saved so they survive a reload and can be attached to a return.
      -- Kept in their own table (read only when shown), not in the in-memory stores.
      CREATE TABLE evidence_images (
        id          text PRIMARY KEY,
        merchant_id text,
        request_id  text,
        created_by  text NOT NULL,
        mime        text NOT NULL,
        size_bytes  integer NOT NULL,
        meta        jsonb NOT NULL,
        image       bytea NOT NULL,
        created_at  timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX evidence_images_request_idx ON evidence_images (request_id);
      CREATE INDEX evidence_images_merchant_idx ON evidence_images (merchant_id, created_at DESC);
    `,
  },
];
