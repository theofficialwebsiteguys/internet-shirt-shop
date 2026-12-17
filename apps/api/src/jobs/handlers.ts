import { QueryTypes } from 'sequelize';
import { getSequelize } from '../database/sequelize.js';
import { syncAllPrintifyProducts, syncPrintifyProduct } from '../modules/catalog/printify-catalog.service.js';
import { reconcileOpenFulfillmentOrders, submitOrderForFulfillment, syncFulfillmentOrder } from '../modules/fulfillment/fulfillment.service.js';
import { sendEmailJob } from '../modules/notifications/notification.service.js';
import { fetchPaymentFeeJob, reconcilePendingCheckouts } from '../modules/payments/payment-events.service.js';
import { logger } from '../utils/logger.js';
import { JobError, type JobHandler } from './worker.js';

function requireString(payload: Record<string, unknown>, key: string): string {
  const v = payload[key];
  if (typeof v !== 'string' || !v) throw new JobError(`Job payload is missing "${key}"`, false);
  return v;
}

/** Periodic housekeeping. Never deletes orders, payments, audit logs or the email ledger. */
export async function maintenanceCleanup(): Promise<Record<string, number>> {
  const sequelize = getSequelize();
  const run = async (sql: string) => {
    const [, meta] = await sequelize.query(sql);
    return (meta as { rowCount?: number } | undefined)?.rowCount ?? 0;
  };
  const result = {
    expiredSessions: await run(`DELETE FROM admin_sessions WHERE absolute_expires_at < now() - interval '7 days' OR (revoked_at IS NOT NULL AND revoked_at < now() - interval '7 days')`),
    // fulfillment.submit rows are kept forever: their unique key is part of the one-submission-per-order guarantee.
    completedJobs: await run(`DELETE FROM background_jobs WHERE status = 'completed' AND type <> 'fulfillment.submit' AND completed_at < now() - interval '30 days'`),
    mockProviderOrders: await run(`DELETE FROM mock_provider_orders WHERE created_at < now() - interval '90 days'`),
  };
  const [stale] = await sequelize.query<{ n: string }>(`SELECT COUNT(*) AS n FROM background_jobs WHERE status = 'dead'`, { type: QueryTypes.SELECT });
  if (Number(stale?.n ?? 0) > 0) logger.warn('Dead background jobs need attention (Admin > Integrations)', { dead: Number(stale?.n) });
  return result;
}

export function buildJobHandlers(): Map<string, JobHandler> {
  return new Map<string, JobHandler>([
    ['email.send', (p) => sendEmailJob(p)],
    ['fulfillment.submit', async (p) => {
      const outcome = await submitOrderForFulfillment(requireString(p, 'orderId'));
      logger.info('Fulfillment submission processed', { orderId: p['orderId'], outcome });
    }],
    ['fulfillment.sync', (p) => syncFulfillmentOrder(requireString(p, 'fulfillmentOrderId'))],
    ['fulfillment.reconcile', async () => {
      const r = await reconcileOpenFulfillmentOrders();
      if (r.resubmitChecks || r.syncs) logger.info('Fulfillment reconciliation queued work', r);
    }],
    ['catalog.sync', async (_p, ctx) => {
      await syncAllPrintifyProducts(ctx.heartbeat);
    }],
    ['catalog.sync_product', async (p) => {
      await syncPrintifyProduct(requireString(p, 'productId'));
    }],
    ['payment.fetch_fee', (p) => fetchPaymentFeeJob(p)],
    ['checkout.reconcile', async () => {
      await reconcilePendingCheckouts();
    }],
    ['maintenance.cleanup', async () => {
      const r = await maintenanceCleanup();
      logger.info('Maintenance cleanup finished', r);
    }],
  ]);
}
