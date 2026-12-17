import {
  DataTypes,
  Model,
  type CreationOptional,
  type InferAttributes,
  type InferCreationAttributes,
  type Sequelize,
} from 'sequelize';

export type WebhookProvider = 'stripe' | 'printify' | 'mock';
export type WebhookStatus = 'received' | 'processed' | 'ignored' | 'failed';

export class WebhookEvent extends Model<InferAttributes<WebhookEvent>, InferCreationAttributes<WebhookEvent>> {
  declare id: CreationOptional<string>;
  declare provider: WebhookProvider;
  declare eventId: string;
  declare eventType: string;
  declare resourceId: string | null;
  declare livemode: boolean | null;
  declare status: CreationOptional<WebhookStatus>;
  declare attempts: CreationOptional<number>;
  declare error: string | null;
  declare summary: CreationOptional<Record<string, unknown>>;
  declare eventCreatedAt: Date | null;
  declare receivedAt: CreationOptional<Date>;
  declare processedAt: Date | null;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;

  static initModel(sequelize: Sequelize) {
    WebhookEvent.init(
      {
        id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
        provider: { type: DataTypes.STRING(20), allowNull: false },
        eventId: { type: DataTypes.STRING(255), allowNull: false },
        eventType: { type: DataTypes.STRING(100), allowNull: false },
        resourceId: { type: DataTypes.STRING(255), allowNull: true },
        livemode: { type: DataTypes.BOOLEAN, allowNull: true },
        status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'received' },
        attempts: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
        error: { type: DataTypes.TEXT, allowNull: true },
        summary: { type: DataTypes.JSONB, allowNull: false, defaultValue: {} },
        eventCreatedAt: { type: DataTypes.DATE, allowNull: true },
        receivedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
        processedAt: { type: DataTypes.DATE, allowNull: true },
        createdAt: DataTypes.DATE,
        updatedAt: DataTypes.DATE,
      },
      { sequelize, tableName: 'webhook_events', modelName: 'WebhookEvent' },
    );
  }
}

export type JobStatus = 'pending' | 'running' | 'completed' | 'dead' | 'cancelled';

export class BackgroundJob extends Model<InferAttributes<BackgroundJob>, InferCreationAttributes<BackgroundJob>> {
  declare id: CreationOptional<string>;
  declare type: string;
  declare payload: CreationOptional<Record<string, unknown>>;
  declare status: CreationOptional<JobStatus>;
  declare priority: CreationOptional<number>;
  declare runAt: CreationOptional<Date>;
  declare attempts: CreationOptional<number>;
  declare maxAttempts: CreationOptional<number>;
  declare uniqueKey: string | null;
  declare lockedBy: string | null;
  declare lockedAt: Date | null;
  declare lockExpiresAt: Date | null;
  declare lastError: string | null;
  declare completedAt: Date | null;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;

  static initModel(sequelize: Sequelize) {
    BackgroundJob.init(
      {
        id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
        type: { type: DataTypes.STRING(60), allowNull: false },
        payload: { type: DataTypes.JSONB, allowNull: false, defaultValue: {} },
        status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'pending' },
        priority: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 100 },
        runAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
        attempts: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
        maxAttempts: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 8 },
        uniqueKey: { type: DataTypes.STRING(200), allowNull: true, unique: true },
        lockedBy: { type: DataTypes.STRING(100), allowNull: true },
        lockedAt: { type: DataTypes.DATE, allowNull: true },
        lockExpiresAt: { type: DataTypes.DATE, allowNull: true },
        lastError: { type: DataTypes.TEXT, allowNull: true },
        completedAt: { type: DataTypes.DATE, allowNull: true },
        createdAt: DataTypes.DATE,
        updatedAt: DataTypes.DATE,
      },
      { sequelize, tableName: 'background_jobs', modelName: 'BackgroundJob' },
    );
  }
}

export type EmailStatus = 'pending' | 'sent' | 'failed' | 'suppressed';

export class EmailNotification extends Model<InferAttributes<EmailNotification>, InferCreationAttributes<EmailNotification>> {
  declare id: CreationOptional<string>;
  declare orderId: string | null;
  declare type: string;
  declare category: CreationOptional<'transactional' | 'internal'>;
  declare recipient: string;
  declare subject: string;
  declare dedupeKey: string;
  declare status: CreationOptional<EmailStatus>;
  declare provider: string | null;
  declare providerMessageId: string | null;
  declare attempts: CreationOptional<number>;
  declare lastError: string | null;
  declare payload: CreationOptional<Record<string, unknown>>;
  declare sentAt: Date | null;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;

  static initModel(sequelize: Sequelize) {
    EmailNotification.init(
      {
        id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
        orderId: { type: DataTypes.UUID, allowNull: true },
        type: { type: DataTypes.STRING(60), allowNull: false },
        category: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'transactional' },
        recipient: { type: DataTypes.STRING(320), allowNull: false },
        subject: { type: DataTypes.STRING(300), allowNull: false },
        dedupeKey: { type: DataTypes.STRING(200), allowNull: false, unique: true },
        status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'pending' },
        provider: { type: DataTypes.STRING(20), allowNull: true },
        providerMessageId: { type: DataTypes.STRING(255), allowNull: true },
        attempts: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
        lastError: { type: DataTypes.TEXT, allowNull: true },
        payload: { type: DataTypes.JSONB, allowNull: false, defaultValue: {} },
        sentAt: { type: DataTypes.DATE, allowNull: true },
        createdAt: DataTypes.DATE,
        updatedAt: DataTypes.DATE,
      },
      { sequelize, tableName: 'email_notifications', modelName: 'EmailNotification' },
    );
  }
}

export class StoreSetting extends Model<InferAttributes<StoreSetting>, InferCreationAttributes<StoreSetting>> {
  declare key: string;
  declare value: unknown;
  declare updatedByAdminId: string | null;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;

  static initModel(sequelize: Sequelize) {
    StoreSetting.init(
      {
        key: { type: DataTypes.STRING(100), primaryKey: true },
        value: { type: DataTypes.JSONB, allowNull: false },
        updatedByAdminId: { type: DataTypes.UUID, allowNull: true },
        createdAt: DataTypes.DATE,
        updatedAt: DataTypes.DATE,
      },
      { sequelize, tableName: 'store_settings', modelName: 'StoreSetting' },
    );
  }
}

export type AuditActorType = 'admin' | 'system' | 'webhook' | 'customer';

export class AuditLog extends Model<InferAttributes<AuditLog>, InferCreationAttributes<AuditLog>> {
  declare id: CreationOptional<string>;
  declare actorType: AuditActorType;
  declare actorId: string | null;
  declare action: string;
  declare entityType: string;
  declare entityId: string | null;
  declare data: CreationOptional<Record<string, unknown>>;
  declare ipAddress: string | null;
  declare createdAt: CreationOptional<Date>;

  static initModel(sequelize: Sequelize) {
    AuditLog.init(
      {
        id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
        actorType: { type: DataTypes.STRING(20), allowNull: false },
        actorId: { type: DataTypes.STRING(100), allowNull: true },
        action: { type: DataTypes.STRING(100), allowNull: false },
        entityType: { type: DataTypes.STRING(50), allowNull: false },
        entityId: { type: DataTypes.STRING(100), allowNull: true },
        data: { type: DataTypes.JSONB, allowNull: false, defaultValue: {} },
        ipAddress: { type: DataTypes.STRING(64), allowNull: true },
        createdAt: DataTypes.DATE,
      },
      { sequelize, tableName: 'audit_logs', modelName: 'AuditLog', updatedAt: false },
    );
  }
}
