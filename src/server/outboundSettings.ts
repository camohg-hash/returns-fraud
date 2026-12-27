// Where the app sends things outside itself, set by the Platform Administrator in the app
// (Admin Panel > Connections) instead of only through server settings:
// - the security alert webhook (Slack, Teams or any service that takes {"text": "..."}),
// - the returns platform callback URL that hears about changed decisions, as a default for every shop
//   and per shop (each shop can use a different returns platform).
// The server settings ALERT_WEBHOOK_URL and RETURNS_PLATFORM_CALLBACK_URL still work as fallbacks.
import { registerValue } from './db.ts';
import { validateWebhookUrl } from './denyAlerts.ts';

export interface OutboundSettings {
  alertWebhookUrl: string;
  returnsCallbackUrl: string;
  shopCallbackUrls: Record<string, string>;
  updatedAt: string | null;
  updatedBy: string | null;
}

let settings: OutboundSettings = {
  alertWebhookUrl: '',
  returnsCallbackUrl: '',
  shopCallbackUrls: {},
  updatedAt: null,
  updatedBy: null,
};

const SHOP_ID_RE = /^[a-z0-9][a-z0-9._-]{0,79}$/;

export function getOutboundSettings(): OutboundSettings {
  return { ...settings, shopCallbackUrls: { ...settings.shopCallbackUrls } };
}

/** The alert webhook in use: the one set in the app, else ALERT_WEBHOOK_URL. */
export function alertWebhookUrl(): string {
  return settings.alertWebhookUrl || (process.env.ALERT_WEBHOOK_URL ?? '').trim();
}

/** The callback URL for a shop: its own, else the default set in the app, else RETURNS_PLATFORM_CALLBACK_URL. */
export function returnsCallbackUrlFor(merchantId: string | null | undefined): string {
  const id = (merchantId ?? '').trim().toLowerCase();
  return (
    (id && settings.shopCallbackUrls[id]) ||
    settings.returnsCallbackUrl ||
    (process.env.RETURNS_PLATFORM_CALLBACK_URL ?? '').trim()
  );
}

function checkUrl(label: string, raw: unknown): { ok: true; url: string } | { ok: false; error: string } {
  if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) return { ok: true, url: '' };
  const r = validateWebhookUrl(raw);
  return r.ok ? r : { ok: false, error: `${label}: ${r.error}` };
}

export function updateOutboundSettings(
  patch: { alertWebhookUrl?: unknown; returnsCallbackUrl?: unknown; shopCallbackUrls?: unknown },
  actorUserId: string
): { ok: true; settings: OutboundSettings } | { ok: false; error: string } {
  const next: OutboundSettings = getOutboundSettings();
  if (patch.alertWebhookUrl !== undefined) {
    const r = checkUrl('Security alert webhook', patch.alertWebhookUrl);
    if (!r.ok) return r;
    next.alertWebhookUrl = r.url;
  }
  if (patch.returnsCallbackUrl !== undefined) {
    const r = checkUrl('Default returns platform URL', patch.returnsCallbackUrl);
    if (!r.ok) return r;
    next.returnsCallbackUrl = r.url;
  }
  if (patch.shopCallbackUrls !== undefined) {
    if (!patch.shopCallbackUrls || typeof patch.shopCallbackUrls !== 'object' || Array.isArray(patch.shopCallbackUrls)) {
      return { ok: false, error: 'Shop URLs must be a list of shop ID to URL.' };
    }
    const entries = Object.entries(patch.shopCallbackUrls as Record<string, unknown>);
    if (entries.length > 2000) return { ok: false, error: 'Too many shop URLs.' };
    const map: Record<string, string> = {};
    for (const [rawId, rawUrl] of entries) {
      const id = rawId.trim().toLowerCase();
      if (!SHOP_ID_RE.test(id)) return { ok: false, error: `"${rawId.slice(0, 40)}" is not a valid shop ID.` };
      const r = checkUrl(`Returns platform URL for ${id}`, rawUrl);
      if (!r.ok) return r;
      if (r.url) map[id] = r.url;
    }
    next.shopCallbackUrls = map;
  }
  next.updatedAt = new Date().toISOString();
  next.updatedBy = actorUserId;
  settings = next;
  return { ok: true, settings: getOutboundSettings() };
}

export function registerOutboundSettingsPersistence(): void {
  registerValue<OutboundSettings>({
    key: 'outbound_settings',
    read: () => settings,
    hydrate: (v) => {
      const raw = (v && typeof v === 'object' ? v : {}) as Partial<OutboundSettings>;
      const shops: Record<string, string> = {};
      for (const [k, u] of Object.entries(raw.shopCallbackUrls ?? {})) if (typeof u === 'string' && u) shops[k] = u;
      settings = {
        alertWebhookUrl: typeof raw.alertWebhookUrl === 'string' ? raw.alertWebhookUrl : '',
        returnsCallbackUrl: typeof raw.returnsCallbackUrl === 'string' ? raw.returnsCallbackUrl : '',
        shopCallbackUrls: shops,
        updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : null,
        updatedBy: typeof raw.updatedBy === 'string' ? raw.updatedBy : null,
      };
    },
  });
}
