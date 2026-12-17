import {
  DataTypes,
  Model,
  type CreationOptional,
  type ForeignKey,
  type InferAttributes,
  type InferCreationAttributes,
  type NonAttribute,
  type Sequelize,
} from 'sequelize';
import type { FulfillmentProviderName, FulfillmentStatus } from '@iss/shared-types';
import type { Order, OrderItem } from './commerce.js';

/**
 * Submission lifecycle of a manufacturing order at the provider:
 *  pending   -> intent recorded, nothing sent yet
 *  in_flight -> request sent; if the process crashes here the outcome is UNKNOWN
 *  unknown   -> ambiguous result (timeout / 5xx); must be reconciled before any retry
 *  created   -> provider confirmed an order id
 *  failed    -> provider definitively rejected it (safe to fix and resubmit as a new reference)
 */
export type SubmissionState = 'pending' | 'in_flight' | 'unknown' | 'created' | 'failed';

export class FulfillmentOrder extends Model<InferAttributes<FulfillmentOrder>, InferCreationAttributes<FulfillmentOrder>> {
  declare id: CreationOptional<string>;
  declare orderId: ForeignKey<Order['id']>;
  declare provider: FulfillmentProviderName;
  declare shopId: string | null;
  declare externalReference: string;
  declare externalOrderId: string | null;
  declare submissionState: CreationOptional<SubmissionState>;
  declare status: CreationOptional<FulfillmentStatus>;
  declare providerStatus: string | null;
  declare attentionRequired: CreationOptional<boolean>;
  declare attentionReason: string | null;
  declare submissionAttempts: CreationOptional<number>;
  declare lastError: string | null;
  declare totalCostCents: number | null;
  declare totalShippingCents: number | null;
  declare totalTaxCents: number | null;
  declare estimatedShippingCents: number | null;
  declare submittedAt: Date | null;
  declare sentToProductionAt: Date | null;
  declare approvedByAdminId: string | null;
  declare cancelledAt: Date | null;
  declare lastSyncedAt: Date | null;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
  declare order?: NonAttribute<Order>;

  static initModel(sequelize: Sequelize) {
    FulfillmentOrder.init(
      {
        id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
        provider: { type: DataTypes.STRING(20), allowNull: false },
        shopId: { type: DataTypes.STRING(40), allowNull: true },
        externalReference: { type: DataTypes.STRING(100), allowNull: false, unique: true },
        externalOrderId: { type: DataTypes.STRING(64), allowNull: true },
        submissionState: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'pending' },
        status: { type: DataTypes.STRING(30), allowNull: false, defaultValue: 'not_submitted' },
        providerStatus: { type: DataTypes.STRING(60), allowNull: true },
        attentionRequired: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
        attentionReason: { type: DataTypes.TEXT, allowNull: true },
        submissionAttempts: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
        lastError: { type: DataTypes.TEXT, allowNull: true },
        totalCostCents: { type: DataTypes.INTEGER, allowNull: true },
        totalShippingCents: { type: DataTypes.INTEGER, allowNull: true },
        totalTaxCents: { type: DataTypes.INTEGER, allowNull: true },
        estimatedShippingCents: { type: DataTypes.INTEGER, allowNull: true },
        submittedAt: { type: DataTypes.DATE, allowNull: true },
        sentToProductionAt: { type: DataTypes.DATE, allowNull: true },
        approvedByAdminId: { type: DataTypes.UUID, allowNull: true },
        cancelledAt: { type: DataTypes.DATE, allowNull: true },
        lastSyncedAt: { type: DataTypes.DATE, allowNull: true },
        createdAt: DataTypes.DATE,
        updatedAt: DataTypes.DATE,
      },
      { sequelize, tableName: 'fulfillment_orders', modelName: 'FulfillmentOrder' },
    );
  }
}

export class Shipment extends Model<InferAttributes<Shipment>, InferCreationAttributes<Shipment>> {
  declare id: CreationOptional<string>;
  declare orderId: ForeignKey<Order['id']>;
  declare fulfillmentOrderId: string | null;
  declare externalKey: string;
  declare carrier: string | null;
  declare trackingNumber: string | null;
  declare trackingUrl: string | null;
  declare status: CreationOptional<'shipped' | 'delivered'>;
  declare shippedAt: Date | null;
  declare deliveredAt: Date | null;
  declare customerNotifiedAt: Date | null;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
  declare items?: NonAttribute<ShipmentItem[]>;

  static initModel(sequelize: Sequelize) {
    Shipment.init(
      {
        id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
        fulfillmentOrderId: { type: DataTypes.UUID, allowNull: true },
        externalKey: { type: DataTypes.STRING(200), allowNull: false, unique: true },
        carrier: { type: DataTypes.STRING(60), allowNull: true },
        trackingNumber: { type: DataTypes.STRING(120), allowNull: true },
        trackingUrl: { type: DataTypes.TEXT, allowNull: true },
        status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'shipped' },
        shippedAt: { type: DataTypes.DATE, allowNull: true },
        deliveredAt: { type: DataTypes.DATE, allowNull: true },
        customerNotifiedAt: { type: DataTypes.DATE, allowNull: true },
        createdAt: DataTypes.DATE,
        updatedAt: DataTypes.DATE,
      },
      { sequelize, tableName: 'shipments', modelName: 'Shipment' },
    );
  }
}

export class ShipmentItem extends Model<InferAttributes<ShipmentItem>, InferCreationAttributes<ShipmentItem>> {
  declare id: CreationOptional<string>;
  declare shipmentId: ForeignKey<Shipment['id']>;
  declare orderItemId: ForeignKey<OrderItem['id']>;
  declare quantity: number;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
  declare orderItem?: NonAttribute<OrderItem>;

  static initModel(sequelize: Sequelize) {
    ShipmentItem.init(
      {
        id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
        quantity: { type: DataTypes.INTEGER, allowNull: false },
        createdAt: DataTypes.DATE,
        updatedAt: DataTypes.DATE,
      },
      { sequelize, tableName: 'shipment_items', modelName: 'ShipmentItem' },
    );
  }
}

/** Simulated provider state for FULFILLMENT_MODE=mock. Never used for real orders. */
export class MockProviderOrder extends Model<InferAttributes<MockProviderOrder>, InferCreationAttributes<MockProviderOrder>> {
  declare id: string;
  declare externalReference: string;
  declare state: Record<string, unknown>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;

  static initModel(sequelize: Sequelize) {
    MockProviderOrder.init(
      {
        id: { type: DataTypes.STRING(64), primaryKey: true },
        externalReference: { type: DataTypes.STRING(100), allowNull: false, unique: true },
        state: { type: DataTypes.JSONB, allowNull: false },
        createdAt: DataTypes.DATE,
        updatedAt: DataTypes.DATE,
      },
      { sequelize, tableName: 'mock_provider_orders', modelName: 'MockProviderOrder' },
    );
  }
}
