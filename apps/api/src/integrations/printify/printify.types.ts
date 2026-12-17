/**
 * Printify REST API v1 shapes, transcribed from https://developers.printify.com/ (verified Dec 2026).
 * Only fields this application reads are typed; unknown fields are ignored.
 * All monetary values from Printify are integer cents.
 */

export interface PrintifyShop {
  id: number;
  title: string;
  sales_channel: string;
}

export interface PrintifyPaginated<T> {
  current_page: number;
  data: T[];
  last_page: number;
  per_page: number;
  total: number;
  next_page_url?: string | null;
}

export interface PrintifyOptionValue {
  id: number;
  title: string;
  colors?: string[];
}

export interface PrintifyOption {
  name: string;
  type: string; // "color" | "size" | "surface" | ...
  values: PrintifyOptionValue[];
}

export interface PrintifyVariant {
  id: number;
  sku?: string;
  cost: number;
  price: number;
  title: string;
  grams?: number;
  is_enabled: boolean;
  is_default?: boolean;
  is_available: boolean;
  options: number[];
}

export interface PrintifyImage {
  src: string;
  variant_ids: number[];
  position: string; // "front" | "back" | "other" | ...
  is_default: boolean;
  mockup_id?: string;
}

export interface PrintifyProduct {
  id: string;
  title: string;
  description?: string;
  tags?: string[];
  options: PrintifyOption[];
  variants: PrintifyVariant[];
  images: PrintifyImage[];
  created_at?: string;
  updated_at?: string;
  visible?: boolean;
  is_locked?: boolean;
  blueprint_id: number;
  print_provider_id: number;
  shop_id?: number;
}

export interface PrintifyAddress {
  first_name: string;
  last_name: string;
  email: string;
  phone?: string;
  country: string;
  region: string;
  address1: string;
  address2?: string;
  city: string;
  zip: string;
}

export interface PrintifyOrderLineInput {
  product_id: string;
  variant_id: number;
  quantity: number;
  external_id?: string;
}

export interface PrintifyCreateOrderInput {
  external_id: string;
  label?: string;
  line_items: PrintifyOrderLineInput[];
  shipping_method: number; // 1 standard, 2 priority, 3 express, 4 economy
  send_shipping_notification: boolean;
  address_to: PrintifyAddress;
}

export interface PrintifyShippingQuote {
  standard?: number;
  express?: number;
  priority?: number;
  printify_express?: number;
  economy?: number;
}

export interface PrintifyOrderLineItem {
  id?: string;
  product_id: string;
  variant_id: number;
  quantity: number;
  print_provider_id?: number;
  cost?: number;
  shipping_cost?: number;
  status?: string;
  metadata?: { title?: string; price?: number; variant_label?: string; sku?: string; external_id?: string };
  sent_to_production_at?: string;
  fulfilled_at?: string;
}

export interface PrintifyShipment {
  carrier?: string;
  number?: string;
  url?: string;
  delivered_at?: string | null;
  line_item_ids?: string[];
}

export interface PrintifyOrder {
  id: string;
  status: string;
  line_items: PrintifyOrderLineItem[];
  total_price?: number;
  total_shipping?: number;
  total_tax?: number;
  shipments?: PrintifyShipment[];
  created_at?: string;
  sent_to_production_at?: string;
  fulfilled_at?: string;
  metadata?: { shop_order_id?: string | number; shop_order_label?: string; order_type?: string };
}

export interface PrintifyWebhook {
  id: string;
  topic: string;
  url: string;
  shop_id: string | number;
}

export interface PrintifyWebhookEvent {
  id: string;
  type: string;
  created_at: string;
  resource: {
    id: string;
    type: string;
    data: Record<string, unknown> | null;
  };
}

/** Order-related topics this application subscribes to. */
export const PRINTIFY_WEBHOOK_TOPICS = [
  'order:created',
  'order:updated',
  'order:sent-to-production',
  'order:shipment:created',
  'order:shipment:delivered',
  'order:line-item:canceled',
  'product:updated',
  'product:deleted',
  'shop:disconnected',
] as const;
