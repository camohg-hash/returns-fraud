/**
 * FUNC-01: edit and delete routes for accounts, shops and notes.
 * Kept in its own file (CODE-01) so server.ts does not grow further.
 */
import type { Express, Request, Response } from 'express';
import { validateReturnNoteInput, type ReturnRequestNote } from '../engine/models.ts';
import type { AuthenticatedUser } from '../engine/rbac.ts';
import { adminEditAccount, adminDeleteAccount, countAccountsForShop, recordRbacAudit, isPlatformAdminActor } from './rbacAuth.ts';
import { editMerchantDetails, deleteMerchantTenant, getMerchantTenantById, listMerchantTenants } from './tenantManager.ts';
import { canSeeShop, shopLimitOf } from './shopScope.ts';

interface Deps {
  authenticate: (req: Request) => AuthenticatedUser | null;
  authorize: (user: AuthenticatedUser, permission: 'tenants:manage' | 'queue:add_note') => boolean;
  notes: ReturnRequestNote[];
  /** Number of saved decisions for a shop (read from the database). */
  countDecisionsForShop: (shopId: string) => Promise<number>;
}

export function registerRecordRoutes(app: Express, deps: Deps): void {
  const need = (req: Request, res: Response): AuthenticatedUser | null => {
    const actor = deps.authenticate(req);
    if (!actor) res.status(401).json({ ok: false, error: 'Authentication required.' });
    return actor;
  };
  const audit = (actor: AuthenticatedUser, action: 'shop_edited' | 'shop_deleted' | 'note_edited' | 'note_deleted', targetId: string, summary: string) =>
    recordRbacAudit({
      actorUid: actor.uid,
      actorUserId: actor.userId,
      actorRole: actor.role,
      action,
      targetId: targetId.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 128) || 'record',
      summary: summary.slice(0, 240),
    });

  // ---- Accounts ----
  app.patch('/api/auth/users/:userId', (req: Request, res: Response) => {
    const actor = need(req, res);
    if (!actor) return;
    const b = (req.body ?? {}) as Record<string, unknown>;
    const result = adminEditAccount({
      actor,
      targetUserId: req.params.userId ?? '',
      displayName: b.displayName,
      email: b.email,
      storeId: b.storeId,
    });
    if (!result.ok) {
      res.status(result.status).json({ ok: false, error: result.error });
      return;
    }
    res.json({ ok: true, user: result.user });
  });

  app.delete('/api/auth/users/:userId', (req: Request, res: Response) => {
    const actor = need(req, res);
    if (!actor) return;
    const b = (req.body ?? {}) as Record<string, unknown>;
    const result = adminDeleteAccount({ actor, targetUserId: req.params.userId ?? '', confirm: b.confirm });
    if (!result.ok) {
      res.status(result.status).json({ ok: false, error: result.error });
      return;
    }
    res.json({ ok: true, userId: result.userId });
  });

  // ---- Shops ----
  app.patch('/api/tenants/:merchantId/details', (req: Request, res: Response) => {
    const actor = need(req, res);
    if (!actor) return;
    if (!deps.authorize(actor, 'tenants:manage') || !canSeeShop(shopLimitOf(actor), req.params.merchantId)) {
      res.status(403).json({ ok: false, error: 'Forbidden: your role cannot edit this shop.' });
      return;
    }
    const b = (req.body ?? {}) as Record<string, unknown>;
    const result = editMerchantDetails(req.params.merchantId ?? '', { name: b.name, domain: b.domain });
    if (!result.ok) {
      res.status(result.status).json({ ok: false, error: result.error });
      return;
    }
    if (result.changes.length > 0) {
      audit(actor, 'shop_edited', result.tenant.merchantId, `Shop ${result.tenant.merchantId} edited: ${result.changes.join('; ')}`);
    }
    const limit = shopLimitOf(actor);
    res.json({ ok: true, tenant: result.tenant, fleet: listMerchantTenants(limit === null ? undefined : { merchantIdFilter: limit }).fleet });
  });

  app.delete('/api/tenants/:merchantId', async (req: Request, res: Response) => {
    const actor = need(req, res);
    if (!actor) return;
    if (!isPlatformAdminActor(actor)) {
      res.status(403).json({ ok: false, error: 'Only the Platform Administrator can delete a shop.' });
      return;
    }
    const id = String(req.params.merchantId ?? '').trim().toLowerCase();
    const shop = getMerchantTenantById(id);
    if (!shop) {
      res.status(404).json({ ok: false, error: 'Shop not found.' });
      return;
    }
    const b = (req.body ?? {}) as Record<string, unknown>;
    if (b.confirm !== id) {
      res.status(400).json({ ok: false, error: `Type the shop ID "${id}" to confirm the deletion.` });
      return;
    }
    if (shop.status !== 'suspended') {
      res.status(409).json({ ok: false, error: 'Deactivate (suspend) the shop first. Only deactivated test shops can be deleted.' });
      return;
    }
    const decisions = await deps.countDecisionsForShop(id);
    if (decisions > 0 || shop.metrics.evaluatedReturns > 0) {
      res.status(409).json({
        ok: false,
        error: `This shop has ${Math.max(decisions, shop.metrics.evaluatedReturns)} scored return(s) in its history, so it cannot be deleted. Keep it deactivated instead.`,
      });
      return;
    }
    const people = countAccountsForShop(id);
    if (people > 0) {
      res.status(409).json({ ok: false, error: `${people} account(s) are still linked to this shop. Move or delete them first.` });
      return;
    }
    const result = deleteMerchantTenant(id);
    if (!result.ok) {
      res.status(result.status).json({ ok: false, error: result.error });
      return;
    }
    audit(actor, 'shop_deleted', id, `Test shop ${id} ("${result.name}") deleted`);
    res.json({ ok: true, merchantId: id, fleet: listMerchantTenants().fleet });
  });

  // ---- Notes: only the person who wrote a note can change or remove it ----
  const findOwnNote = (req: Request, res: Response, actor: AuthenticatedUser): ReturnRequestNote | null => {
    const note = deps.notes.find((n) => n.noteId === req.params.noteId);
    if (!note) {
      res.status(404).json({ ok: false, error: 'Note not found.' });
      return null;
    }
    if (note.authorUid !== actor.uid) {
      res.status(403).json({ ok: false, error: 'Only the person who wrote a note can change or delete it.' });
      return null;
    }
    if (!deps.authorize(actor, 'queue:add_note')) {
      res.status(403).json({ ok: false, error: 'Your role cannot change notes.' });
      return null;
    }
    return note;
  };

  app.patch('/api/notes/:noteId', (req: Request, res: Response) => {
    const actor = need(req, res);
    if (!actor) return;
    const note = findOwnNote(req, res, actor);
    if (!note) return;
    const b = (req.body ?? {}) as Record<string, unknown>;
    const v = validateReturnNoteInput({ requestId: note.requestId, content: b.content, category: b.category ?? note.category });
    if (!v.ok) {
      res.status(400).json({ ok: false, error: v.error });
      return;
    }
    const before = note.content;
    note.content = v.content;
    note.category = v.category;
    note.editedAt = new Date().toISOString();
    audit(actor, 'note_edited', note.noteId, `Note ${note.noteId} on ${note.requestId} edited by its author. Before: "${before.slice(0, 80)}"`);
    res.json({ ok: true, note });
  });

  app.delete('/api/notes/:noteId', (req: Request, res: Response) => {
    const actor = need(req, res);
    if (!actor) return;
    const note = findOwnNote(req, res, actor);
    if (!note) return;
    const idx = deps.notes.indexOf(note);
    if (idx >= 0) deps.notes.splice(idx, 1);
    audit(actor, 'note_deleted', note.noteId, `Note ${note.noteId} on ${note.requestId} deleted by its author. Text: "${note.content.slice(0, 80)}"`);
    res.json({ ok: true, noteId: note.noteId });
  });
}
