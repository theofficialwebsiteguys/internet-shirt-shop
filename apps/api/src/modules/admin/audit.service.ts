import type { Transaction } from 'sequelize';
import { AuditLog, type AuditActorType } from '../../database/models/index.js';
import { redact } from '../../utils/logger.js';

export interface AuditActor {
  type: AuditActorType;
  id?: string | null;
  ip?: string | null;
}

export const SYSTEM_ACTOR: AuditActor = { type: 'system', id: null };

/**
 * Record an important state transition or administrative action.
 * `data` is redacted of personal information before storage.
 */
export async function audit(
  actor: AuditActor,
  action: string,
  entityType: string,
  entityId: string | null,
  data: Record<string, unknown> = {},
  transaction?: Transaction,
): Promise<void> {
  await AuditLog.create(
    {
      actorType: actor.type,
      actorId: actor.id ?? null,
      action,
      entityType,
      entityId,
      data: redact(data) as Record<string, unknown>,
      ipAddress: actor.ip ?? null,
    },
    { transaction },
  );
}
