import type { Sequelize } from 'sequelize';
import { AdminSession, AdminUser } from './admin.js';
import { Collection, Product, ProductImage, ProductVariant } from './catalog.js';
import { Customer, MarketingAttribution, Order, OrderItem, Payment, Refund, ShippingRule } from './commerce.js';
import { FulfillmentOrder, MockProviderOrder, Shipment, ShipmentItem } from './fulfillment.js';
import { AuditLog, BackgroundJob, EmailNotification, StoreSetting, WebhookEvent } from './operations.js';

export * from './admin.js';
export * from './catalog.js';
export * from './commerce.js';
export * from './fulfillment.js';
export * from './operations.js';

let initialized = false;

export function initModels(sequelize: Sequelize): void {
  if (initialized) return;
  for (const model of [
    AdminUser, AdminSession, Customer, Collection, Product, ProductVariant, ProductImage,
    Order, OrderItem, Payment, Refund, MarketingAttribution, ShippingRule,
    FulfillmentOrder, Shipment, ShipmentItem, MockProviderOrder,
    WebhookEvent, BackgroundJob, EmailNotification, StoreSetting, AuditLog,
  ]) {
    model.initModel(sequelize);
  }

  AdminUser.hasMany(AdminSession, { foreignKey: 'adminUserId', as: 'sessions' });
  AdminSession.belongsTo(AdminUser, { foreignKey: 'adminUserId', as: 'adminUser' });

  Collection.hasMany(Product, { foreignKey: 'collectionId', as: 'products' });
  Product.belongsTo(Collection, { foreignKey: 'collectionId', as: 'collection' });
  Product.hasMany(ProductVariant, { foreignKey: 'productId', as: 'variants' });
  ProductVariant.belongsTo(Product, { foreignKey: 'productId', as: 'product' });
  Product.hasMany(ProductImage, { foreignKey: 'productId', as: 'images' });
  ProductImage.belongsTo(Product, { foreignKey: 'productId', as: 'product' });

  Customer.hasMany(Order, { foreignKey: 'customerId', as: 'orders' });
  Order.belongsTo(Customer, { foreignKey: 'customerId', as: 'customer' });
  Order.hasMany(OrderItem, { foreignKey: 'orderId', as: 'items' });
  OrderItem.belongsTo(Order, { foreignKey: 'orderId', as: 'order' });
  Order.hasMany(Payment, { foreignKey: 'orderId', as: 'payments' });
  Payment.belongsTo(Order, { foreignKey: 'orderId', as: 'order' });
  Order.hasMany(Refund, { foreignKey: 'orderId', as: 'refunds' });
  Refund.belongsTo(Order, { foreignKey: 'orderId', as: 'order' });
  Order.hasOne(MarketingAttribution, { foreignKey: 'orderId', as: 'attribution' });
  MarketingAttribution.belongsTo(Order, { foreignKey: 'orderId', as: 'order' });

  Order.hasMany(FulfillmentOrder, { foreignKey: 'orderId', as: 'fulfillmentOrders' });
  FulfillmentOrder.belongsTo(Order, { foreignKey: 'orderId', as: 'order' });
  Order.hasMany(Shipment, { foreignKey: 'orderId', as: 'shipments' });
  Shipment.belongsTo(Order, { foreignKey: 'orderId', as: 'order' });
  Shipment.hasMany(ShipmentItem, { foreignKey: 'shipmentId', as: 'items' });
  ShipmentItem.belongsTo(Shipment, { foreignKey: 'shipmentId', as: 'shipment' });
  ShipmentItem.belongsTo(OrderItem, { foreignKey: 'orderItemId', as: 'orderItem' });

  initialized = true;
}
