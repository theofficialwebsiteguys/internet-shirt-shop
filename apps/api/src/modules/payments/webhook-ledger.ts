import { QueryTypes } from 'sequelize';
import { getSequelize } from '../../database/sequelize.js';
import { WebhookEvent, type WebhookProvider } from '../../database/models/index.js';
import { errorMessage } from '../../utils/errors.js';

/**
 * Webhook de-duplication ledger. The unique (provider, event_id) constraint guarantees that an
 * event is processed at most once successfully; failed events can be re-delivered and retried.
 * Only non-sensitive metadata is stored.
 */
export async function recordWebhookEvent(input: {
  provider: WebhookProvider;
  eventId: string;
  eventType: string;
  resourceId: string | null;
  livemode: boolean | null;
  eventCreatedAt: Date | null;
  summary: Record<string, unknown>;
}): Promise<{ id: string; duplicate: boolean }> {
  const rows = await getSequelize().query<{ id: string }>(
    `INSERT INTO webhook_events (id, provider, event_id, event_type, resource_id, livemode, status, attempts, summary, event_created_at, received_at, created_at, updated_at)
     VALUES (gen_random_uuid(), :provider, :eventId, :eventType, :resourceId, :livemode, 'received', 1, CAST(:summary AS jsonb), :eventCreatedAt, now(), now(), now())
     ON CONFLICT (provider, event_id) DO NOTHING RETURNING id`,
    {
      type: QueryTypes.SELECT,
      replacements: { ...input, summary: JSON.stringify(input.summary) },
    },
  );
  if (rows[0]) return { id: rows[0].id, duplicate: false };

  const existing = await WebhookEvent.findOne({ where: { provider: input.provider, eventId: input.eventId } });
  if (!existing) throw new Error('Webhook ledger race: event vanished');
  if (existing.status === 'failed' || existing.status === 'received') {
    // A previous delivery failed (or crashed mid-way): allow reprocessing. Handlers are idempotent.
    await existing.update({ attempts: existing.attempts + 1, status: 'received', error: null });
    return { id: existing.id, duplicate: false };
  }
  return { id: existing.id, duplicate: true };
}

export async function finishWebhookEvent(id: string, status: 'processed' | 'ignored' | 'failed', err?: unknown): Promise<void> {
  await WebhookEvent.update(
    { status, processedAt: new Date(), error: err ? errorMessage(err).slice(0, 2000) : null },
    { where: { id } },
  );
}
