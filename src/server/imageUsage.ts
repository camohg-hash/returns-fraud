/**
 * Daily limits on AI image generation, so a busy (or misused) account cannot run up the Google bill.
 * Counted in units: a 1K image is 1, 2K is 2, 4K is 4 (bigger images use the costlier model).
 * The counts are saved in the database, so a restart does not reset them. They start again each day (UTC).
 *
 *   IMAGE_DAILY_PER_USER  units one person may use a day (default 30)
 *   IMAGE_DAILY_PER_SHOP  units one shop's people may use together a day (default 100)
 *   IMAGE_DAILY_TOTAL     units the whole app may use a day (default 300)
 *
 * The Platform Administrator is limited only by the whole-app total.
 */
import { registerValue } from './db.ts';

interface ImageUsage {
  day: string;
  users: Record<string, number>;
  shops: Record<string, number>;
  total: number;
}

let usage: ImageUsage = { day: '', users: {}, shops: {}, total: 0 };

const today = () => new Date().toISOString().slice(0, 10);

const limit = (name: string, fallback: number) => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
};

export function imageUnits(imageSize: string): number {
  return imageSize === '4K' ? 4 : imageSize === '2K' ? 2 : 1;
}

function current(): ImageUsage {
  const d = today();
  if (usage.day !== d) usage = { day: d, users: {}, shops: {}, total: 0 };
  return usage;
}

export interface ImageReservation {
  day: string;
  userKey: string;
  shopKey: string | null;
  units: number;
}

/** Takes the units before the image is made; give them back with releaseImageUnits if it fails. */
export function reserveImageUnits(params: {
  userId: string;
  shopId: string | null;
  isAdmin: boolean;
  units: number;
}): { ok: true; reservation: ImageReservation } | { ok: false; error: string } {
  const u = current();
  const userKey = params.userId.trim().toLowerCase();
  const shopKey = params.isAdmin ? null : (params.shopId ?? '').trim().toLowerCase() || null;
  const units = Math.max(1, Math.floor(params.units));
  const total = limit('IMAGE_DAILY_TOTAL', 300);
  const perUser = limit('IMAGE_DAILY_PER_USER', 30);
  const perShop = limit('IMAGE_DAILY_PER_SHOP', 100);
  const tomorrow = 'The limit starts again tomorrow (UTC).';
  if (u.total + units > total) {
    return { ok: false, error: `The app has reached today's image limit (${total} units; 1K = 1, 2K = 2, 4K = 4). ${tomorrow}` };
  }
  if (!params.isAdmin) {
    if ((u.users[userKey] ?? 0) + units > perUser) {
      const left = Math.max(0, perUser - (u.users[userKey] ?? 0));
      return { ok: false, error: `You have reached your daily image limit (${perUser} units; 1K = 1, 2K = 2, 4K = 4; ${left} left). Try a smaller size or wait. ${tomorrow}` };
    }
    if (shopKey && (u.shops[shopKey] ?? 0) + units > perShop) {
      return { ok: false, error: `Your shop has reached its daily image limit (${perShop} units). ${tomorrow}` };
    }
  }
  u.total += units;
  u.users[userKey] = (u.users[userKey] ?? 0) + units;
  if (shopKey) u.shops[shopKey] = (u.shops[shopKey] ?? 0) + units;
  return { ok: true, reservation: { day: u.day, userKey, shopKey, units } };
}

/** Gives the units back when no image was made (an error, a refusal or a timeout). */
export function releaseImageUnits(r: ImageReservation | null): void {
  if (!r || usage.day !== r.day) return;
  usage.total = Math.max(0, usage.total - r.units);
  usage.users[r.userKey] = Math.max(0, (usage.users[r.userKey] ?? 0) - r.units);
  if (r.shopKey) usage.shops[r.shopKey] = Math.max(0, (usage.shops[r.shopKey] ?? 0) - r.units);
}

export function registerImageUsagePersistence(): void {
  registerValue<ImageUsage>({
    key: 'image_usage',
    read: () => current(),
    hydrate: (v) => {
      const raw = (v && typeof v === 'object' ? v : {}) as Partial<ImageUsage>;
      const clean = (o: unknown) => {
        const out: Record<string, number> = {};
        if (o && typeof o === 'object') {
          for (const [k, n] of Object.entries(o as Record<string, unknown>)) {
            if (typeof n === 'number' && Number.isFinite(n) && n > 0) out[k] = n;
          }
        }
        return out;
      };
      usage = {
        day: typeof raw.day === 'string' ? raw.day : '',
        users: clean(raw.users),
        shops: clean(raw.shops),
        total: typeof raw.total === 'number' && raw.total > 0 ? raw.total : 0,
      };
    },
  });
}
