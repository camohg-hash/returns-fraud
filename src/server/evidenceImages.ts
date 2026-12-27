// Evidence Studio images: saved in their own database table so they survive a reload and can be
// attached to a return. The image bytes are read only when an image is shown, never kept in memory.
import crypto from 'node:crypto';
import { getPool } from './db.ts';

export const EVIDENCE_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp']);
export const EVIDENCE_IMAGE_MAX_BYTES = 6 * 1024 * 1024;
export const EVIDENCE_IMAGES_PER_SHOP = 2000;

export interface EvidenceImageMeta {
  id: string;
  merchantId: string | null;
  requestId: string | null;
  createdBy: string;
  mime: string;
  sizeBytes: number;
  createdAt: string;
  prompt: string;
  mode: 'create' | 'edit';
  aspectRatio: string;
  imageSize: string;
  model: string;
}

/** Who can see what: the administrator and exempt roles see every shop; others only their own shop. */
export interface EvidenceScope {
  allShops: boolean;
  shop: string | null;
}

type Row = {
  id: string;
  merchant_id: string | null;
  request_id: string | null;
  created_by: string;
  mime: string;
  size_bytes: number;
  meta: Record<string, unknown>;
  created_at: Date;
};

function toMeta(r: Row): EvidenceImageMeta {
  const m = r.meta ?? {};
  return {
    id: r.id,
    merchantId: r.merchant_id,
    requestId: r.request_id,
    createdBy: r.created_by,
    mime: r.mime,
    sizeBytes: r.size_bytes,
    createdAt: new Date(r.created_at).toISOString(),
    prompt: typeof m.prompt === 'string' ? m.prompt : '',
    mode: m.mode === 'edit' ? 'edit' : 'create',
    aspectRatio: typeof m.aspectRatio === 'string' ? m.aspectRatio : '',
    imageSize: typeof m.imageSize === 'string' ? m.imageSize : '',
    model: typeof m.model === 'string' ? m.model : '',
  };
}

/** Reads "data:image/...;base64,..." into bytes, or explains what is wrong. */
export function parseImageDataUrl(
  dataUrl: unknown
): { ok: true; mime: string; bytes: Buffer } | { ok: false; error: string } {
  if (typeof dataUrl !== 'string') return { ok: false, error: 'imageDataUrl is required.' };
  const m = /^data:(image\/[a-z]+);base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl.replace(/\s+/g, ''));
  if (!m) return { ok: false, error: 'imageDataUrl must be a base64 PNG, JPEG or WebP data URL.' };
  if (!EVIDENCE_IMAGE_MIMES.has(m[1])) return { ok: false, error: 'Only PNG, JPEG and WebP images can be saved.' };
  const bytes = Buffer.from(m[2], 'base64');
  if (bytes.length === 0) return { ok: false, error: 'The image is empty.' };
  if (bytes.length > EVIDENCE_IMAGE_MAX_BYTES) return { ok: false, error: 'The image is larger than 6 MB.' };
  // Check the file really starts like the type it claims (PNG / JPEG / WebP signatures).
  const sig = bytes.subarray(0, 12);
  const looks =
    (m[1] === 'image/png' && sig[0] === 0x89 && sig[1] === 0x50 && sig[2] === 0x4e && sig[3] === 0x47) ||
    (m[1] === 'image/jpeg' && sig[0] === 0xff && sig[1] === 0xd8) ||
    (m[1] === 'image/webp' && sig.toString('ascii', 0, 4) === 'RIFF' && sig.toString('ascii', 8, 12) === 'WEBP');
  if (!looks) return { ok: false, error: 'The image data does not match its type.' };
  return { ok: true, mime: m[1], bytes };
}

function clean(text: unknown, max: number): string {
  return typeof text === 'string' ? text.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : '';
}

export async function saveEvidenceImage(params: {
  mime: string;
  bytes: Buffer;
  merchantId: string | null;
  requestId: string | null;
  createdBy: string;
  prompt: unknown;
  mode: unknown;
  aspectRatio: unknown;
  imageSize: unknown;
  model: unknown;
}): Promise<{ ok: true; image: EvidenceImageMeta } | { ok: false; status: number; error: string }> {
  const p = getPool();
  const count = await p.query<{ n: string }>(
    'SELECT count(*)::text AS n FROM evidence_images WHERE merchant_id IS NOT DISTINCT FROM $1',
    [params.merchantId]
  );
  if (Number(count.rows[0]?.n ?? 0) >= EVIDENCE_IMAGES_PER_SHOP) {
    return { ok: false, status: 409, error: `This shop already has ${EVIDENCE_IMAGES_PER_SHOP} saved images. Delete some first.` };
  }
  const id = `img_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
  const meta = {
    prompt: clean(params.prompt, 2000),
    mode: params.mode === 'edit' ? 'edit' : 'create',
    aspectRatio: clean(params.aspectRatio, 10),
    imageSize: clean(params.imageSize, 10),
    model: clean(params.model, 80),
  };
  const r = await p.query<Row>(
    `INSERT INTO evidence_images (id, merchant_id, request_id, created_by, mime, size_bytes, meta, image)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING id, merchant_id, request_id, created_by, mime, size_bytes, meta, created_at`,
    [id, params.merchantId, params.requestId, params.createdBy, params.mime, params.bytes.length, meta, params.bytes]
  );
  return { ok: true, image: toMeta(r.rows[0]) };
}

function scopeClause(scope: EvidenceScope, startAt: number): { sql: string; args: unknown[] } {
  if (scope.allShops) return { sql: 'TRUE', args: [] };
  return { sql: `merchant_id = $${startAt}`, args: [scope.shop ?? '\u0000none'] };
}

export async function listEvidenceImages(
  scope: EvidenceScope,
  filter: { requestId?: string | null; limit?: number }
): Promise<EvidenceImageMeta[]> {
  const sc = scopeClause(scope, 1);
  const args: unknown[] = [...sc.args];
  let where = sc.sql;
  if (filter.requestId) {
    args.push(filter.requestId);
    where += ` AND request_id = $${args.length}`;
  }
  const limit = Math.min(Math.max(Number(filter.limit) || 100, 1), 500);
  args.push(limit);
  const r = await getPool().query<Row>(
    `SELECT id, merchant_id, request_id, created_by, mime, size_bytes, meta, created_at
     FROM evidence_images WHERE ${where} ORDER BY created_at DESC LIMIT $${args.length}`,
    args
  );
  return r.rows.map(toMeta);
}

export async function getEvidenceImageMeta(scope: EvidenceScope, id: string): Promise<EvidenceImageMeta | null> {
  const sc = scopeClause(scope, 2);
  const r = await getPool().query<Row>(
    `SELECT id, merchant_id, request_id, created_by, mime, size_bytes, meta, created_at
     FROM evidence_images WHERE id = $1 AND ${sc.sql}`,
    [id, ...sc.args]
  );
  return r.rows[0] ? toMeta(r.rows[0]) : null;
}

export async function getEvidenceImageFile(scope: EvidenceScope, id: string): Promise<{ mime: string; bytes: Buffer } | null> {
  const sc = scopeClause(scope, 2);
  const r = await getPool().query<{ mime: string; image: Buffer }>(
    `SELECT mime, image FROM evidence_images WHERE id = $1 AND ${sc.sql}`,
    [id, ...sc.args]
  );
  return r.rows[0] ? { mime: r.rows[0].mime, bytes: r.rows[0].image } : null;
}

export async function attachEvidenceImage(
  scope: EvidenceScope,
  id: string,
  requestId: string | null,
  merchantId: string | null
): Promise<EvidenceImageMeta | null> {
  const sc = scopeClause(scope, 4);
  const r = await getPool().query<Row>(
    `UPDATE evidence_images SET request_id = $2, merchant_id = COALESCE($3, merchant_id)
     WHERE id = $1 AND ${sc.sql}
     RETURNING id, merchant_id, request_id, created_by, mime, size_bytes, meta, created_at`,
    [id, requestId, merchantId, ...sc.args]
  );
  return r.rows[0] ? toMeta(r.rows[0]) : null;
}

export async function deleteEvidenceImage(scope: EvidenceScope, id: string): Promise<boolean> {
  const sc = scopeClause(scope, 2);
  const r = await getPool().query(`DELETE FROM evidence_images WHERE id = $1 AND ${sc.sql}`, [id, ...sc.args]);
  return (r.rowCount ?? 0) > 0;
}
