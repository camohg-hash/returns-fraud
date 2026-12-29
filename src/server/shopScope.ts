/**
 * Shop separation. Only the Platform Administrator sees every shop; everyone else (staff included)
 * sees and changes their own shop only.
 */
import type { AuthenticatedUser } from '../engine/rbac.ts';
import { isPlatformAdminActor } from './rbacAuth.ts';

/** null = no limit (Platform Administrator). A string is the only shop allowed; '' = no shop, sees nothing. */
export type ShopLimit = string | null;

export const normalizeShopId = (value: unknown): string =>
  typeof value === 'string' ? value.trim().toLowerCase() : '';

export function shopLimitOf(actor: AuthenticatedUser): ShopLimit {
  return isPlatformAdminActor(actor) ? null : normalizeShopId(actor.storeId);
}

export function canSeeShop(limit: ShopLimit, shopId: unknown): boolean {
  return limit === null || (limit !== '' && normalizeShopId(shopId) === limit);
}
