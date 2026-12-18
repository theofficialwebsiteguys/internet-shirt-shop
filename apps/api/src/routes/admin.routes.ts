import { Router, type Request } from 'express';
import { Op, type WhereOptions } from 'sequelize';
import { z } from 'zod';
import { getConfig } from '../config/env.js';
import { AuditLog, Order, WebhookEvent } from '../database/models/index.js';
import { enqueueJob, retryJob } from '../jobs/queue.js';
import { clientIp, noStore, parse, rateLimit } from '../middleware/common.js';
import type { AuditActor } from '../modules/admin/audit.service.js';
import { audit } from '../modules/admin/audit.service.js';
import { defaultMode, getAttributionReport, getDashboard, type DashboardRange } from '../modules/admin/dashboard.service.js';
import { getIntegrationStatus, getLaunchChecklist, runDiagnostic } from '../modules/admin/integrations.service.js';
import { changePassword, login, logout, requireAdmin } from '../modules/auth/auth.service.js';
import { getCustomer, listCustomers, updateCustomerNotes } from '../modules/customers/customers.service.js';
import {
  approveProduction,
  cancelFulfillment,
  getPauseState,
  releaseHeldOrders,
  retryFulfillment,
} from '../modules/fulfillment/fulfillment.service.js';
import { registerPrintifyWebhooks } from '../modules/fulfillment/printify-webhook.service.js';
import { resendEmail } from '../modules/notifications/notification.service.js';
import { getOrderDetail, listJobs, listOrders, updateOrderNotes, updateShippingAddress } from '../modules/orders/admin-orders.service.js';
import { createAdminRefund } from '../modules/payments/payment-events.service.js';
import { getAllSettings, listShippingRules, updateSettings, updateShippingRule } from '../modules/settings/settings.admin.js';
import { patchSetting } from '../modules/settings/settings.service.js';
import { badRequest, conflict, forbidden, notFound } from '../utils/errors.js';
import { emailField, pageField, pageSizeField, uuidField } from '../utils/validation.js';
import { adminCatalogRouter } from './admin-catalog.routes.js';

export function actorOf(req: Request): AuditActor {
  return { type: 'admin', id: req.admin!.id, ip: clientIp(req) };
}

/** Destructive or money-moving actions must carry an explicit `confirm: true` from the UI dialog. */
const confirmed = z.literal(true, { error: 'Explicit confirmation is required for this action.' });

const dateParam = z.string().regex(/^\d{4}-\d{2}-\d{2}(T[\d:.]+Z?)?$/).transform((v) => new Date(v));

/** An IANA time zone name such as America/New_York, as browsers report it. */
const timeZoneParam = z
  .string()
  .max(64)
  .regex(/^[A-Za-z]+(?:[/_+-][A-Za-z0-9]+)*$/)
  .refine((tz) => {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: tz });
      return true;
    } catch {
      return false;
    }
  }, 'Unknown time zone.');

function rangeFrom(query: unknown): DashboardRange {
  const q = parse(
    z.object({
      from: dateParam.optional(),
      to: dateParam.optional(),
      mode: z.enum(['mock', 'test', 'live', 'all']).optional(),
      tz: timeZoneParam.optional(),
    }),
    query,
  );
  const to = q.to ?? new Date();
  const from = q.from ?? new Date(to.getTime() - 30 * 86400_000);
  if (from >= to) throw badRequest('"from" must be before "to".');
  if (to.getTime() - from.getTime() > 3 * 366 * 86400_000) throw badRequest('Date range too large (max 3 years).');
  return { from, to, mode: q.mode ?? defaultMode(), timeZone: q.tz };
}

export function adminRouter(): Router {
  const r = Router();
  r.use(noStore);
  r.use((_req, res, next) => {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    next();
  });

  // ---- Authentication -------------------------------------------------------------------------
  const loginSchema = z.object({ email: emailField, password: z.string().min(1).max(256) });
  r.post(
    '/auth/login',
    rateLimit({ name: 'login-ip', windowMs: 15 * 60_000, max: 20 }),
    rateLimit({ name: 'login-email', windowMs: 15 * 60_000, max: 10, key: (req) => String((req.body as { email?: unknown })?.email ?? '').toLowerCase().slice(0, 254) }),
    async (req, res) => {
      // Login CSRF protection: a browser-sent login must come from the storefront origin.
      const origin = req.headers.origin;
      if (origin && !getConfig().corsOrigins.includes(origin)) throw forbidden('Request origin not allowed.');
      const body = parse(loginSchema, req.body);
      res.json(await login(req, res, body.email, body.password));
    },
  );

  r.use(requireAdmin);

  r.get('/auth/me', (req, res) => {
    const a = req.admin!;
    res.json({ user: { id: a.id, email: a.email, name: a.name, role: a.role }, csrfToken: a.csrfToken });
  });

  r.post('/auth/logout', async (req, res) => {
    await logout(req, res);
    res.json({ ok: true });
  });

  r.post('/auth/change-password', rateLimit({ name: 'change-password', windowMs: 15 * 60_000, max: 10 }), async (req, res) => {
    const body = parse(z.object({ currentPassword: z.string().min(1).max(256), newPassword: z.string().min(1).max(256) }), req.body);
    await changePassword(req.admin!.id, body.currentPassword, body.newPassword, req.admin!.sessionId);
    res.json({ ok: true });
  });

  // ---- Dashboard & analytics -------------------------------------------------------------------
  r.get('/dashboard', async (req, res) => {
    res.json(await getDashboard(rangeFrom(req.query)));
  });

  r.get('/analytics/attribution', async (req, res) => {
    res.json(await getAttributionReport(rangeFrom(req.query)));
  });

  // ---- Orders --------------------------------------------------------------------------------
  r.get('/orders', async (req, res) => {
    const q = parse(
      z.object({
        q: z.string().trim().max(120).optional(),
        paymentStatus: z.string().max(40).optional(),
        fulfillmentStatus: z.string().max(40).optional(),
        mode: z.enum(['mock', 'test', 'live']).optional(),
        from: dateParam.optional(),
        to: dateParam.optional(),
        attention: z.enum(['true', 'false']).optional(),
        page: pageField,
        pageSize: pageSizeField,
      }),
      req.query,
    );
    res.json(await listOrders({ ...q, attention: q.attention === 'true' }));
  });

  r.get('/orders/:id', async (req, res) => {
    res.json(await getOrderDetail(parse(uuidField, req.params.id)));
  });

  r.patch('/orders/:id/notes', async (req, res) => {
    const { internalNotes } = parse(z.object({ internalNotes: z.string().max(5000).nullable() }), req.body);
    res.json(await updateOrderNotes(parse(uuidField, req.params.id), internalNotes, actorOf(req)));
  });

  r.patch('/orders/:id/shipping-address', async (req, res) => {
    const address = parse(
      z.object({
        name: z.string().trim().min(1).max(120),
        line1: z.string().trim().min(1).max(200),
        line2: z.string().trim().max(200).nullable(),
        city: z.string().trim().min(1).max(100),
        state: z.string().trim().min(2).max(50),
        postalCode: z.string().trim().min(3).max(20),
        country: z.string().trim().length(2).toUpperCase(),
        phone: z.string().trim().max(40).nullable(),
      }),
      req.body,
    );
    res.json(await updateShippingAddress(parse(uuidField, req.params.id), address, actorOf(req)));
  });

  /** Approve a held order for production at the provider (this incurs the production charge). */
  r.post('/orders/:id/approve-production', async (req, res) => {
    parse(z.object({ confirm: confirmed }), req.body);
    await approveProduction(parse(uuidField, req.params.id), actorOf(req));
    res.json({ ok: true });
  });

  r.post('/orders/:id/retry-fulfillment', async (req, res) => {
    parse(z.object({ confirm: confirmed }), req.body);
    await retryFulfillment(parse(uuidField, req.params.id), actorOf(req));
    res.json({ ok: true });
  });

  r.post('/orders/:id/cancel-fulfillment', async (req, res) => {
    const body = parse(z.object({ confirm: confirmed, notifyCustomer: z.boolean().default(true), reason: z.string().trim().max(500).nullable().default(null) }), req.body);
    res.json(await cancelFulfillment(parse(uuidField, req.params.id), actorOf(req), { notifyCustomer: body.notifyCustomer, reason: body.reason }));
  });

  r.post('/orders/:id/refunds', rateLimit({ name: 'refunds', windowMs: 60_000, max: 10 }), async (req, res) => {
    const body = parse(
      z.object({
        confirm: confirmed,
        amountCents: z.number().int().min(1),
        reason: z.enum(['requested_by_customer', 'duplicate', 'fraudulent']).nullable().default(null),
        note: z.string().trim().max(1000).nullable().default(null),
      }),
      req.body,
    );
    const refund = await createAdminRefund(parse(uuidField, req.params.id), body.amountCents, { reason: body.reason, note: body.note, actor: actorOf(req) });
    res.status(201).json(refund);
  });

  r.post('/orders/:id/sync', async (req, res) => {
    const id = parse(uuidField, req.params.id);
    const { FulfillmentOrder } = await import('../database/models/index.js');
    const fos = await FulfillmentOrder.findAll({ where: { orderId: id, externalOrderId: { [Op.ne]: null } } });
    if (!fos.length) throw conflict('This order has not been created at the fulfillment provider yet.');
    for (const fo of fos) {
      await enqueueJob('fulfillment.sync', { fulfillmentOrderId: fo.id }, { uniqueKey: `fulfillment.sync:${fo.id}:manual:${Date.now()}`, priority: 10 });
    }
    await audit(actorOf(req), 'fulfillment.sync_requested', 'order', id, {});
    res.status(202).json({ queued: fos.length });
  });

  r.post('/orders/:id/emails/:notificationId/resend', rateLimit({ name: 'resend', windowMs: 60_000, max: 10 }), async (req, res) => {
    const orderId = parse(uuidField, req.params.id);
    const notificationId = parse(uuidField, req.params.notificationId);
    const { EmailNotification } = await import('../database/models/index.js');
    const original = await EmailNotification.findOne({ where: { id: notificationId, orderId } });
    if (!original) throw notFound('Email not found for this order.');
    const id = await resendEmail(notificationId);
    await audit(actorOf(req), 'email.resent', 'order', orderId, { type: original.type });
    res.status(202).json({ id });
  });

  /** Issue a new tracking link (invalidates the old one), e.g. if a customer forwarded it by mistake. */
  r.post('/orders/:id/rotate-tracking-link', async (req, res) => {
    parse(z.object({ confirm: confirmed }), req.body);
    const id = parse(uuidField, req.params.id);
    const order = await Order.findByPk(id);
    if (!order) throw notFound('Order not found.');
    const { hashTrackingToken, deriveTrackingToken } = await import('../modules/orders/tracking-token.js');
    const version = order.trackingTokenVersion + 1;
    await order.update({ trackingTokenVersion: version, trackingTokenHash: hashTrackingToken(deriveTrackingToken(order.id, version)) });
    await audit(actorOf(req), 'order.tracking_link_rotated', 'order', id, { version });
    res.json({ ok: true });
  });

  // ---- Customers -----------------------------------------------------------------------------
  r.get('/customers', async (req, res) => {
    const q = parse(z.object({ q: z.string().trim().max(120).optional(), mode: z.enum(['mock', 'test', 'live']).optional(), page: pageField, pageSize: pageSizeField }), req.query);
    res.json(await listCustomers(q.q, q.mode, q.page, q.pageSize));
  });

  r.get('/customers/:id', async (req, res) => {
    res.json(await getCustomer(parse(uuidField, req.params.id)));
  });

  r.patch('/customers/:id/notes', async (req, res) => {
    const { notes } = parse(z.object({ notes: z.string().max(5000).nullable() }), req.body);
    res.json(await updateCustomerNotes(parse(uuidField, req.params.id), notes, actorOf(req)));
  });

  // ---- Catalog (products, Printify, collections) ---------------------------------------------------
  r.use(adminCatalogRouter());

  // ---- Settings ------------------------------------------------------------------------------
  r.get('/settings', async (_req, res) => {
    res.json(await getAllSettings());
  });

  r.patch('/settings/:key', async (req, res) => {
    res.json(await updateSettings(String(req.params.key), req.body, actorOf(req)));
  });

  r.get('/shipping-rules', async (_req, res) => {
    res.json(await listShippingRules());
  });

  r.patch('/shipping-rules/:id', async (req, res) => {
    res.json(await updateShippingRule(parse(uuidField, req.params.id), req.body, actorOf(req)));
  });

  // ---- Fulfillment controls ------------------------------------------------------------------
  r.get('/fulfillment/pause', async (_req, res) => {
    res.json(await getPauseState());
  });

  /** Emergency pause: stops every new provider submission immediately. Unpausing requires confirmation. */
  r.post('/fulfillment/pause', async (req, res) => {
    const body = parse(z.object({ paused: z.boolean(), reason: z.string().trim().max(300).nullable().default(null), confirm: z.boolean().optional() }), req.body);
    if (!body.paused && body.confirm !== true) throw badRequest('Confirm that you want to resume fulfillment.', undefined, 'confirmation_required');
    await patchSetting('fulfillment', { paused: body.paused, pausedReason: body.paused ? body.reason ?? 'Paused by admin' : null }, { adminId: req.admin!.id });
    await audit(actorOf(req), body.paused ? 'fulfillment.paused' : 'fulfillment.unpaused', 'setting', 'fulfillment', { reason: body.reason });
    res.json(await getPauseState());
  });

  r.post('/fulfillment/release-held', async (req, res) => {
    parse(z.object({ confirm: confirmed }), req.body);
    res.json({ released: await releaseHeldOrders(actorOf(req)) });
  });

  // ---- Integrations & operations ---------------------------------------------------------------
  r.get('/integrations', async (_req, res) => {
    res.json(await getIntegrationStatus());
  });

  r.post('/integrations/diagnostics/:name', rateLimit({ name: 'diagnostics', windowMs: 60_000, max: 10 }), async (req, res) => {
    const name = parse(z.enum(['stripe', 'printify', 'email']), req.params.name);
    res.json(await runDiagnostic(name));
  });

  r.post('/integrations/printify/webhooks', async (req, res) => {
    parse(z.object({ confirm: confirmed }), req.body);
    res.json(await registerPrintifyWebhooks(actorOf(req)));
  });

  r.get('/launch-checklist', async (_req, res) => {
    res.json(await getLaunchChecklist());
  });

  r.get('/jobs', async (req, res) => {
    const { status } = parse(z.object({ status: z.enum(['pending', 'running', 'completed', 'dead']).optional() }), req.query);
    res.json(await listJobs(status));
  });

  r.post('/jobs/:id/retry', async (req, res) => {
    const id = parse(uuidField, req.params.id);
    if (!(await retryJob(id))) throw conflict('Only failed (dead) jobs can be retried.');
    await audit(actorOf(req), 'job.retried', 'job', id, {});
    res.json({ ok: true });
  });

  r.get('/webhook-events', async (req, res) => {
    const q = parse(z.object({ provider: z.enum(['stripe', 'printify', 'mock']).optional(), status: z.enum(['received', 'processed', 'ignored', 'failed']).optional(), page: pageField }), req.query);
    const where: WhereOptions<WebhookEvent> = {};
    if (q.provider) Object.assign(where, { provider: q.provider });
    if (q.status) Object.assign(where, { status: q.status });
    const { rows, count } = await WebhookEvent.findAndCountAll({ where, order: [['receivedAt', 'DESC']], limit: 50, offset: (q.page - 1) * 50 });
    res.json({ items: rows, total: count, page: q.page, pageSize: 50 });
  });

  r.get('/audit', async (req, res) => {
    const q = parse(z.object({ entityType: z.string().max(40).optional(), entityId: z.string().max(80).optional(), page: pageField }), req.query);
    const where: WhereOptions<AuditLog> = {};
    if (q.entityType) Object.assign(where, { entityType: q.entityType });
    if (q.entityId) Object.assign(where, { entityId: q.entityId });
    const { rows, count } = await AuditLog.findAndCountAll({ where, order: [['createdAt', 'DESC']], limit: 50, offset: (q.page - 1) * 50 });
    res.json({ items: rows, total: count, page: q.page, pageSize: 50 });
  });

  r.get('/environment', (_req, res) => {
    const c = getConfig();
    res.json({ env: c.env, paymentsMode: c.payments.mode, fulfillmentMode: c.fulfillment.mode, devToolsEnabled: c.devToolsEnabled, appUrl: c.appUrl, apiUrl: c.apiUrl });
  });

  return r;
}
