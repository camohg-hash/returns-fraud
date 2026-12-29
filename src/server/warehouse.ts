import { registerCollection } from './db.ts';
import type { WarehouseStockStatus, WarehouseStockUpdate } from '../engine/ghostReturns.ts';

/**
 * Warehouse stock updates sent by the client's real warehouse system (GHOST-01).
 * The app never makes these up: the Ghost Return Monitor reads only what arrives here.
 */
export interface StoredWarehouseUpdate extends WarehouseStockUpdate {
  merchant_id: string | null;
  received_at: string;
}

const VALID_STATUS = new Set<WarehouseStockStatus>([
  'restocked',
  'manual_override_restock',
  'no_stock_received',
  'qc_hold',
  'rejected_at_dock',
  'quantity_shortage',
]);
const MAX_MEMORY = 5000;
const MAX_PER_CALL = 500;
const store: StoredWarehouseUpdate[] = [];

const str = (v: unknown, max: number): string | null =>
  typeof v === 'string' && v.trim().length > 0 && v.trim().length <= max ? v.trim() : null;
const count = (v: unknown): number | null =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 1_000_000 ? v : null;

export function ingestWarehouseUpdates(
  raw: unknown,
  merchantId: string | null,
  now: number = Date.now()
): { ok: true; accepted: number; duplicates: number } | { ok: false; error: string; details: string[] } {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { updates?: unknown }).updates)
      ? ((raw as { updates: unknown[] }).updates)
      : raw && typeof raw === 'object'
        ? [raw]
        : [];
  if (list.length === 0) return { ok: false, error: 'Send one stock update or { updates: [...] }.', details: [] };
  if (list.length > MAX_PER_CALL) return { ok: false, error: `At most ${MAX_PER_CALL} updates per call.`, details: [] };

  const problems: string[] = [];
  const clean: StoredWarehouseUpdate[] = [];
  list.forEach((item, i) => {
    const o = (item ?? {}) as Record<string, unknown>;
    const bad = (m: string) => problems.push(`updates[${i}]: ${m}`);
    const stock_event_id = str(o.stock_event_id, 128);
    const warehouse_id = str(o.warehouse_id, 64);
    const rma_id = str(o.rma_id, 128);
    const sku = str(o.sku, 64);
    const item_name = str(o.item_name, 200) ?? sku;
    const expected = count(o.expected_qty);
    const received = count(o.received_qty);
    const status = o.wms_status as WarehouseStockStatus;
    const value = typeof o.unit_value === 'number' && Number.isFinite(o.unit_value) && o.unit_value >= 0 && o.unit_value < 10_000_000 ? o.unit_value : null;
    const at = typeof o.updated_at === 'string' ? Date.parse(o.updated_at) : NaN;
    if (!stock_event_id) bad('stock_event_id is required (1-128 characters).');
    if (!warehouse_id) bad('warehouse_id is required.');
    if (!rma_id) bad('rma_id (the return id) is required.');
    if (!sku) bad('sku is required.');
    if (expected === null || received === null) bad('expected_qty and received_qty must be whole numbers of 0 or more.');
    if (value === null) bad('unit_value must be a number of 0 or more.');
    if (!VALID_STATUS.has(status)) bad(`wms_status must be one of ${Array.from(VALID_STATUS).join(', ')}.`);
    if (Number.isNaN(at) || at > now + 86_400_000 || at < Date.UTC(2000, 0, 1)) bad('updated_at must be a real date, not in the future.');
    if (typeof o.refund_released !== 'boolean') bad('refund_released must be true or false.');
    if (problems.length > 0 && problems[problems.length - 1].startsWith(`updates[${i}]`)) return;
    clean.push({
      stock_event_id: stock_event_id!,
      warehouse_id: warehouse_id!,
      rma_id: rma_id!,
      sku: sku!,
      item_name: item_name!,
      expected_qty: expected!,
      received_qty: received!,
      unit_value: value!,
      wms_status: status,
      operator_id: str(o.operator_id, 64) ?? 'unknown',
      refund_released: o.refund_released as boolean,
      updated_at: new Date(at).toISOString(),
      notes: typeof o.notes === 'string' ? o.notes.slice(0, 500) : '',
      merchant_id: merchantId,
      received_at: new Date(now).toISOString(),
    });
  });
  if (problems.length > 0) return { ok: false, error: `${problems.length} problem(s); nothing was saved.`, details: problems.slice(0, 50) };

  let accepted = 0;
  let duplicates = 0;
  for (const u of clean) {
    if (store.some((s) => s.stock_event_id === u.stock_event_id && s.merchant_id === u.merchant_id)) {
      duplicates += 1;
      continue;
    }
    store.unshift(u);
    accepted += 1;
  }
  if (store.length > MAX_MEMORY) store.length = MAX_MEMORY;
  return { ok: true, accepted, duplicates };
}

export function listWarehouseUpdates(merchantId: string | null | undefined, limit = 200): StoredWarehouseUpdate[] {
  return store
    .filter((s) => !merchantId || s.merchant_id === merchantId)
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
    .slice(0, Math.max(1, Math.min(1000, limit)));
}

export function registerWarehousePersistence(): void {
  registerCollection<StoredWarehouseUpdate>({
    table: 'warehouse_updates',
    id: (u) => `${u.merchant_id ?? '-'}:${u.stock_event_id}`,
    extraColumns: ['merchant_id', 'rma_id', 'updated_at_ts'],
    extra: (u) => [u.merchant_id, u.rma_id, u.updated_at],
    immutable: true,
    keepWhenTrimmed: true,
    read: () => store,
    hydrate: (rows) => {
      store.length = 0;
      store.push(...rows.slice(0, MAX_MEMORY));
    },
    loadLimit: MAX_MEMORY,
  });
}

/** For erasing one customer's personal data: the stored stock updates, changed in place by the caller. */
export function warehouseRecordsForErase(): object[] {
  return store as unknown as object[];
}
