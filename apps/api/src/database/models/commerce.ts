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
import type { FulfillmentProviderName, FulfillmentStatus, OrderMode, PaymentStatus } from '@iss/shared-types';

export interface ShippingAddress {
  name: string | null;
  line1: string | null;
  line2: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  country: string | null;
  phone: string | null;
}

export class Customer extends Model<InferAttributes<Customer>, InferCreationAttributes<Customer>> {
  declare id: CreationOptional<string>;
  declare mode: OrderMode;
  declare email: string;
  declare fullName: string | null;
  declare phone: string | null;
  declare notes: string | null;
  declare acceptsMarketing: CreationOptional<boolean>;
  declare firstOrderAt: Date | null;
  declare lastOrderAt: Date | null;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
  declare orders?: NonAttribute<Order[]>;

  static initModel(sequelize: Sequelize) {
    Customer.init(
      {
        id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
        mode: { type: DataTypes.STRING(10), allowNull: false },
        email: { type: DataTypes.STRING(320), allowNull: false, set(v: string) { this.setDataValue('email', v.trim().toLowerCase()); } },
        fullName: { type: DataTypes.STRING(200), allowNull: true },
        phone: { type: DataTypes.STRING(40), allowNull: true },
        notes: { type: DataTypes.TEXT, allowNull: true },
        acceptsMarketing: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
        firstOrderAt: { type: DataTypes.DATE, allowNull: true },
        lastOrderAt: { type: DataTypes.DATE, allowNull: true },
        createdAt: DataTypes.DATE,
        updatedAt: DataTypes.DATE,
      },
      { sequelize, tableName: 'customers', modelName: 'Customer' },
    );
  }
}

export class Order extends Model<InferAttributes<Order>, InferCreationAttributes<Order>> {
  declare id: CreationOptional<string>;
  declare orderNumber: string;
  declare mode: OrderMode;
  declare salesChannel: CreationOptional<string>;
  declare customerId: ForeignKey<Customer['id']> | null;
  declare email: string | null;
  declare customerName: string | null;
  declare phone: string | null;
  declare shippingAddress: ShippingAddress | null;
  declare currency: string;
  declare subtotalCents: number;
  declare discountCents: CreationOptional<number>;
  declare shippingCents: number;
  declare taxCents: CreationOptional<number>;
  declare totalCents: number;
  declare refundedCents: CreationOptional<number>;
  declare estimatedProductionCostCents: CreationOptional<number>;
  declare actualProductionCostCents: number | null;
  declare estimatedFulfillmentShippingCents: number | null;
  declare actualFulfillmentShippingCents: number | null;
  declare actualFulfillmentTaxCents: number | null;
  declare processingFeeCents: number | null;
  declare paymentStatus: CreationOptional<PaymentStatus>;
  declare fulfillmentStatus: CreationOptional<FulfillmentStatus>;
  declare fulfillmentHoldReason: string | null;
  declare fulfillmentAttention: string | null;
  declare checkoutIdempotencyKey: string | null;
  declare cartHash: string | null;
  declare checkoutSessionId: string | null;
  declare checkoutUrl: string | null;
  declare checkoutExpiresAt: Date | null;
  declare paymentIntentId: string | null;
  declare paidAt: Date | null;
  declare expiredAt: Date | null;
  declare cancelledAt: Date | null;
  declare trackingTokenHash: string | null;
  declare trackingTokenVersion: CreationOptional<number>;
  declare shippingQuote: Record<string, unknown> | null;
  declare discountDetails: Record<string, unknown> | null;
  declare internalNotes: string | null;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
  declare items?: NonAttribute<OrderItem[]>;
  declare customer?: NonAttribute<Customer | null>;

  static initModel(sequelize: Sequelize) {
    Order.init(
      {
        id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
        orderNumber: { type: DataTypes.STRING(24), allowNull: false, unique: true },
        mode: { type: DataTypes.STRING(10), allowNull: false },
        salesChannel: { type: DataTypes.STRING(30), allowNull: false, defaultValue: 'website' },
        email: { type: DataTypes.STRING(320), allowNull: true },
        customerName: { type: DataTypes.STRING(200), allowNull: true },
        phone: { type: DataTypes.STRING(40), allowNull: true },
        shippingAddress: { type: DataTypes.JSONB, allowNull: true },
        currency: { type: DataTypes.STRING(3), allowNull: false },
        subtotalCents: { type: DataTypes.INTEGER, allowNull: false },
        discountCents: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
        shippingCents: { type: DataTypes.INTEGER, allowNull: false },
        taxCents: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
        totalCents: { type: DataTypes.INTEGER, allowNull: false },
        refundedCents: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
        estimatedProductionCostCents: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
        actualProductionCostCents: { type: DataTypes.INTEGER, allowNull: true },
        estimatedFulfillmentShippingCents: { type: DataTypes.INTEGER, allowNull: true },
        actualFulfillmentShippingCents: { type: DataTypes.INTEGER, allowNull: true },
        actualFulfillmentTaxCents: { type: DataTypes.INTEGER, allowNull: true },
        processingFeeCents: { type: DataTypes.INTEGER, allowNull: true },
        paymentStatus: { type: DataTypes.STRING(30), allowNull: false, defaultValue: 'pending' },
        fulfillmentStatus: { type: DataTypes.STRING(30), allowNull: false, defaultValue: 'not_submitted' },
        fulfillmentHoldReason: { type: DataTypes.STRING(120), allowNull: true },
        fulfillmentAttention: { type: DataTypes.TEXT, allowNull: true },
        checkoutIdempotencyKey: { type: DataTypes.STRING(100), allowNull: true, unique: true },
        cartHash: { type: DataTypes.STRING(64), allowNull: true },
        checkoutSessionId: { type: DataTypes.STRING(255), allowNull: true, unique: true },
        checkoutUrl: { type: DataTypes.TEXT, allowNull: true },
        checkoutExpiresAt: { type: DataTypes.DATE, allowNull: true },
        paymentIntentId: { type: DataTypes.STRING(255), allowNull: true },
        paidAt: { type: DataTypes.DATE, allowNull: true },
        expiredAt: { type: DataTypes.DATE, allowNull: true },
        cancelledAt: { type: DataTypes.DATE, allowNull: true },
        trackingTokenHash: { type: DataTypes.STRING(64), allowNull: true, unique: true },
        trackingTokenVersion: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
        shippingQuote: { type: DataTypes.JSONB, allowNull: true },
        discountDetails: { type: DataTypes.JSONB, allowNull: true },
        internalNotes: { type: DataTypes.TEXT, allowNull: true },
        createdAt: DataTypes.DATE,
        updatedAt: DataTypes.DATE,
      },
      { sequelize, tableName: 'orders', modelName: 'Order' },
    );
  }
}

/** Immutable snapshot of what was sold. Never rewritten by catalog changes. */
export class OrderItem extends Model<InferAttributes<OrderItem>, InferCreationAttributes<OrderItem>> {
  declare id: CreationOptional<string>;
  declare orderId: ForeignKey<Order['id']>;
  declare productId: string | null;
  declare variantId: string | null;
  declare productName: string;
  declare productSlug: string | null;
  declare sku: string | null;
  declare colorName: string;
  declare size: string;
  declare imageUrl: string | null;
  declare quantity: number;
  declare unitPriceCents: number;
  declare lineSubtotalCents: number;
  declare discountCents: CreationOptional<number>;
  declare estimatedUnitCostCents: number | null;
  declare actualUnitCostCents: number | null;
  declare actualShippingCostCents: number | null;
  declare fulfillmentProvider: FulfillmentProviderName;
  declare printifyShopId: string | null;
  declare externalProductId: string | null;
  declare externalVariantId: string | null;
  declare printProviderId: number | null;
  declare externalLineItemId: string | null;
  declare providerLineStatus: string | null;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;

  static initModel(sequelize: Sequelize) {
    OrderItem.init(
      {
        id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
        productId: { type: DataTypes.UUID, allowNull: true },
        variantId: { type: DataTypes.UUID, allowNull: true },
        productName: { type: DataTypes.STRING(200), allowNull: false },
        productSlug: { type: DataTypes.STRING(160), allowNull: true },
        sku: { type: DataTypes.STRING(120), allowNull: true },
        colorName: { type: DataTypes.STRING(100), allowNull: false },
        size: { type: DataTypes.STRING(20), allowNull: false },
        imageUrl: { type: DataTypes.TEXT, allowNull: true },
        quantity: { type: DataTypes.INTEGER, allowNull: false },
        unitPriceCents: { type: DataTypes.INTEGER, allowNull: false },
        lineSubtotalCents: { type: DataTypes.INTEGER, allowNull: false },
        discountCents: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
        estimatedUnitCostCents: { type: DataTypes.INTEGER, allowNull: true },
        actualUnitCostCents: { type: DataTypes.INTEGER, allowNull: true },
        actualShippingCostCents: { type: DataTypes.INTEGER, allowNull: true },
        fulfillmentProvider: { type: DataTypes.STRING(20), allowNull: false },
        printifyShopId: { type: DataTypes.STRING(40), allowNull: true },
        externalProductId: { type: DataTypes.STRING(64), allowNull: true },
        externalVariantId: { type: DataTypes.STRING(64), allowNull: true },
        printProviderId: { type: DataTypes.INTEGER, allowNull: true },
        externalLineItemId: { type: DataTypes.STRING(64), allowNull: true },
        providerLineStatus: { type: DataTypes.STRING(60), allowNull: true },
        createdAt: DataTypes.DATE,
        updatedAt: DataTypes.DATE,
      },
      { sequelize, tableName: 'order_items', modelName: 'OrderItem' },
    );
  }
}

export type PaymentRecordStatus = 'pending' | 'succeeded' | 'failed' | 'expired' | 'partially_refunded' | 'refunded' | 'disputed';

export class Payment extends Model<InferAttributes<Payment>, InferCreationAttributes<Payment>> {
  declare id: CreationOptional<string>;
  declare orderId: ForeignKey<Order['id']>;
  declare provider: 'stripe' | 'mock';
  declare livemode: CreationOptional<boolean>;
  declare checkoutSessionId: string | null;
  declare paymentIntentId: string | null;
  declare chargeId: string | null;
  declare status: PaymentRecordStatus;
  declare amountCents: number;
  declare amountRefundedCents: CreationOptional<number>;
  declare currency: string;
  declare feeCents: number | null;
  declare netCents: number | null;
  declare paymentMethodType: string | null;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;

  static initModel(sequelize: Sequelize) {
    Payment.init(
      {
        id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
        provider: { type: DataTypes.STRING(20), allowNull: false },
        livemode: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
        checkoutSessionId: { type: DataTypes.STRING(255), allowNull: true },
        paymentIntentId: { type: DataTypes.STRING(255), allowNull: true },
        chargeId: { type: DataTypes.STRING(255), allowNull: true },
        status: { type: DataTypes.STRING(30), allowNull: false },
        amountCents: { type: DataTypes.INTEGER, allowNull: false },
        amountRefundedCents: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
        currency: { type: DataTypes.STRING(3), allowNull: false },
        feeCents: { type: DataTypes.INTEGER, allowNull: true },
        netCents: { type: DataTypes.INTEGER, allowNull: true },
        paymentMethodType: { type: DataTypes.STRING(60), allowNull: true },
        createdAt: DataTypes.DATE,
        updatedAt: DataTypes.DATE,
      },
      { sequelize, tableName: 'payments', modelName: 'Payment' },
    );
  }
}

export type RefundStatus = 'pending' | 'succeeded' | 'failed' | 'canceled' | 'requires_action';

export class Refund extends Model<InferAttributes<Refund>, InferCreationAttributes<Refund>> {
  declare id: CreationOptional<string>;
  declare orderId: ForeignKey<Order['id']>;
  declare paymentId: string | null;
  declare provider: 'stripe' | 'mock';
  declare providerRefundId: string | null;
  declare amountCents: number;
  declare currency: string;
  declare status: RefundStatus;
  declare reason: string | null;
  declare note: string | null;
  declare initiatedByAdminId: string | null;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;

  static initModel(sequelize: Sequelize) {
    Refund.init(
      {
        id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
        paymentId: { type: DataTypes.UUID, allowNull: true },
        provider: { type: DataTypes.STRING(20), allowNull: false },
        providerRefundId: { type: DataTypes.STRING(255), allowNull: true },
        amountCents: { type: DataTypes.INTEGER, allowNull: false },
        currency: { type: DataTypes.STRING(3), allowNull: false },
        status: { type: DataTypes.STRING(30), allowNull: false },
        reason: { type: DataTypes.STRING(60), allowNull: true },
        note: { type: DataTypes.TEXT, allowNull: true },
        initiatedByAdminId: { type: DataTypes.UUID, allowNull: true },
        createdAt: DataTypes.DATE,
        updatedAt: DataTypes.DATE,
      },
      { sequelize, tableName: 'refunds', modelName: 'Refund' },
    );
  }
}

export class MarketingAttribution extends Model<InferAttributes<MarketingAttribution>, InferCreationAttributes<MarketingAttribution>> {
  declare id: CreationOptional<string>;
  declare orderId: ForeignKey<Order['id']>;
  declare sessionKey: string | null;
  declare source: string | null;
  declare medium: string | null;
  declare campaign: string | null;
  declare content: string | null;
  declare term: string | null;
  declare referrerHost: string | null;
  declare landingPath: string | null;
  declare landingProductSlug: string | null;
  declare landingCollectionSlug: string | null;
  declare clickIdType: string | null;
  declare touchedAt: Date | null;
  declare firstTouch: Record<string, unknown> | null;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;

  static initModel(sequelize: Sequelize) {
    MarketingAttribution.init(
      {
        id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
        sessionKey: { type: DataTypes.STRING(64), allowNull: true },
        source: { type: DataTypes.STRING(200), allowNull: true },
        medium: { type: DataTypes.STRING(200), allowNull: true },
        campaign: { type: DataTypes.STRING(200), allowNull: true },
        content: { type: DataTypes.STRING(200), allowNull: true },
        term: { type: DataTypes.STRING(200), allowNull: true },
        referrerHost: { type: DataTypes.STRING(255), allowNull: true },
        landingPath: { type: DataTypes.STRING(500), allowNull: true },
        landingProductSlug: { type: DataTypes.STRING(160), allowNull: true },
        landingCollectionSlug: { type: DataTypes.STRING(160), allowNull: true },
        clickIdType: { type: DataTypes.STRING(10), allowNull: true },
        touchedAt: { type: DataTypes.DATE, allowNull: true },
        firstTouch: { type: DataTypes.JSONB, allowNull: true },
        createdAt: DataTypes.DATE,
        updatedAt: DataTypes.DATE,
      },
      { sequelize, tableName: 'marketing_attributions', modelName: 'MarketingAttribution' },
    );
  }
}

export class ShippingRule extends Model<InferAttributes<ShippingRule>, InferCreationAttributes<ShippingRule>> {
  declare id: CreationOptional<string>;
  declare name: string;
  declare countryCode: string;
  declare currency: CreationOptional<string>;
  declare firstItemCents: number;
  declare additionalItemCents: number;
  declare groupBy: CreationOptional<'provider' | 'order'>;
  declare freeShippingEnabled: CreationOptional<boolean>;
  declare freeShippingThresholdCents: number | null;
  declare estimatedProviderFirstItemCents: number | null;
  declare estimatedProviderAdditionalItemCents: number | null;
  declare estimatedDaysMin: number | null;
  declare estimatedDaysMax: number | null;
  declare isActive: CreationOptional<boolean>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;

  static initModel(sequelize: Sequelize) {
    ShippingRule.init(
      {
        id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
        name: { type: DataTypes.STRING(120), allowNull: false },
        countryCode: { type: DataTypes.STRING(2), allowNull: false },
        currency: { type: DataTypes.STRING(3), allowNull: false, defaultValue: 'USD' },
        firstItemCents: { type: DataTypes.INTEGER, allowNull: false },
        additionalItemCents: { type: DataTypes.INTEGER, allowNull: false },
        groupBy: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'provider' },
        freeShippingEnabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
        freeShippingThresholdCents: { type: DataTypes.INTEGER, allowNull: true },
        estimatedProviderFirstItemCents: { type: DataTypes.INTEGER, allowNull: true },
        estimatedProviderAdditionalItemCents: { type: DataTypes.INTEGER, allowNull: true },
        estimatedDaysMin: { type: DataTypes.INTEGER, allowNull: true },
        estimatedDaysMax: { type: DataTypes.INTEGER, allowNull: true },
        isActive: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
        createdAt: DataTypes.DATE,
        updatedAt: DataTypes.DATE,
      },
      { sequelize, tableName: 'shipping_rules', modelName: 'ShippingRule' },
    );
  }
}
