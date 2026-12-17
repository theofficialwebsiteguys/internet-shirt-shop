import { formatCents } from '../../utils/money.js';

/**
 * Transactional email templates. Branding is Internet Shirt Shop's retail identity only:
 * plain, professional, table-based HTML for broad email-client support, plus a text version.
 * All interpolated values are HTML-escaped.
 */

export interface EmailBrand {
  storeName: string;
  appUrl: string;
  supportEmail: string | null;
  businessName: string | null;
  businessAddress: string | null;
}

export interface EmailLine {
  name: string;
  color: string;
  size: string;
  quantity: number;
  lineTotalCents: number;
}

export interface OrderEmailData {
  orderNumber: string;
  customerName: string | null;
  currency: string;
  lines: EmailLine[];
  subtotalCents: number;
  discountCents: number;
  shippingCents: number;
  taxCents: number;
  totalCents: number;
  trackingUrl: string | null;
  shipTo: string | null;
}

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

const esc = (v: unknown) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

function layout(brand: EmailBrand, heading: string, bodyHtml: string): string {
  const footer = [
    brand.businessName ? esc(brand.businessName) : esc(brand.storeName),
    brand.businessAddress ? esc(brand.businessAddress) : null,
    brand.supportEmail ? `Questions? Contact <a href="mailto:${esc(brand.supportEmail)}" style="color:#23342E;">${esc(brand.supportEmail)}</a>` : null,
  ].filter(Boolean).join('<br>');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(heading)}</title></head>
<body style="margin:0;padding:0;background:#F4F3EE;font-family:Lato,Helvetica,Arial,sans-serif;color:#222222;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F4F3EE;padding:24px 0;">
<tr><td align="center">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#FFFFFF;border:1px solid #DCDCD6;">
<tr><td style="background:#23342E;padding:20px 28px;color:#FFFFFF;font-size:20px;font-weight:900;letter-spacing:0.04em;text-transform:uppercase;">${esc(brand.storeName)}</td></tr>
<tr><td style="padding:28px;">
<h1 style="margin:0 0 16px;font-size:22px;line-height:1.3;color:#222222;">${esc(heading)}</h1>
${bodyHtml}
</td></tr>
<tr><td style="padding:20px 28px;border-top:1px solid #DCDCD6;font-size:13px;line-height:1.6;color:#666666;">${footer}</td></tr>
</table>
</td></tr></table>
</body></html>`;
}

function button(href: string, label: string): string {
  return `<p style="margin:24px 0;"><a href="${esc(href)}" style="display:inline-block;background:#23342E;color:#FFFFFF;text-decoration:none;padding:12px 22px;font-weight:700;border-radius:4px;">${esc(label)}</a></p>`;
}

function linesTable(d: OrderEmailData): string {
  const rows = d.lines
    .map((l) => `<tr>
      <td style="padding:10px 0;border-bottom:1px solid #EEEEEA;font-size:15px;"><strong>${esc(l.name)}</strong><br><span style="color:#666666;font-size:13px;">${esc(l.color)} / ${esc(l.size)} &times; ${l.quantity}</span></td>
      <td align="right" style="padding:10px 0;border-bottom:1px solid #EEEEEA;font-size:15px;white-space:nowrap;">${formatCents(l.lineTotalCents, d.currency)}</td>
    </tr>`)
    .join('');
  const totalRow = (label: string, cents: number, bold = false, negative = false) =>
    `<tr><td style="padding:4px 0;font-size:14px;${bold ? 'font-weight:700;' : 'color:#444;'}">${label}</td><td align="right" style="padding:4px 0;font-size:14px;${bold ? 'font-weight:700;' : ''}">${negative ? '-' : ''}${formatCents(cents, d.currency)}</td></tr>`;
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rows}</table>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:12px;">
    ${totalRow('Subtotal', d.subtotalCents)}
    ${d.discountCents ? totalRow('Discount', d.discountCents, false, true) : ''}
    ${totalRow('Shipping', d.shippingCents)}
    ${d.taxCents ? totalRow('Tax', d.taxCents) : ''}
    ${totalRow('Total', d.totalCents, true)}
  </table>`;
}

function linesText(d: OrderEmailData): string {
  const lines = d.lines.map((l) => `- ${l.name} (${l.color} / ${l.size}) x${l.quantity}: ${formatCents(l.lineTotalCents, d.currency)}`);
  lines.push('', `Subtotal: ${formatCents(d.subtotalCents, d.currency)}`);
  if (d.discountCents) lines.push(`Discount: -${formatCents(d.discountCents, d.currency)}`);
  lines.push(`Shipping: ${formatCents(d.shippingCents, d.currency)}`);
  if (d.taxCents) lines.push(`Tax: ${formatCents(d.taxCents, d.currency)}`);
  lines.push(`Total: ${formatCents(d.totalCents, d.currency)}`);
  return lines.join('\n');
}

const greet = (name: string | null) => (name ? `Hi ${name.split(' ')[0]},` : 'Hello,');

export function orderConfirmationEmail(brand: EmailBrand, d: OrderEmailData): RenderedEmail {
  const subject = `Order confirmed: ${d.orderNumber}`;
  const intro = `Thank you for your order. We've received your payment and your shirts will now be printed to order. We'll email you again when your order ships.`;
  const html = layout(brand, `Thanks for your order`, `
    <p style="font-size:15px;line-height:1.6;">${esc(greet(d.customerName))}</p>
    <p style="font-size:15px;line-height:1.6;">${esc(intro)}</p>
    <p style="font-size:15px;"><strong>Order number:</strong> ${esc(d.orderNumber)}</p>
    ${linesTable(d)}
    ${d.shipTo ? `<p style="font-size:14px;color:#444;margin-top:20px;"><strong>Shipping to:</strong><br>${esc(d.shipTo).replace(/\n/g, '<br>')}</p>` : ''}
    ${d.trackingUrl ? button(d.trackingUrl, 'View order status') : ''}`);
  const text = `${greet(d.customerName)}\n\n${intro}\n\nOrder number: ${d.orderNumber}\n\n${linesText(d)}\n\n${d.trackingUrl ? `View order status: ${d.trackingUrl}\n` : ''}`;
  return { subject, html, text };
}

export interface ShipmentEmailData extends OrderEmailData {
  carrier: string | null;
  trackingNumber: string | null;
  carrierTrackingUrl: string | null;
  shippedLines: Array<{ name: string; color: string; size: string; quantity: number }>;
  partial: boolean;
}

export function shipmentEmail(brand: EmailBrand, d: ShipmentEmailData): RenderedEmail {
  const subject = d.partial ? `Part of your order has shipped: ${d.orderNumber}` : `Your order has shipped: ${d.orderNumber}`;
  const intro = d.partial
    ? 'Part of your order is on its way. The remaining items are still being printed or will ship separately, and we will email you when they ship.'
    : 'Good news: your order is on its way.';
  const items = d.shippedLines.map((l) => `<li>${esc(l.name)} (${esc(l.color)} / ${esc(l.size)}) &times; ${l.quantity}</li>`).join('');
  const html = layout(brand, d.partial ? 'Part of your order has shipped' : 'Your order has shipped', `
    <p style="font-size:15px;line-height:1.6;">${esc(greet(d.customerName))}</p>
    <p style="font-size:15px;line-height:1.6;">${esc(intro)}</p>
    <p style="font-size:15px;"><strong>Order number:</strong> ${esc(d.orderNumber)}</p>
    ${d.carrier || d.trackingNumber ? `<p style="font-size:15px;"><strong>Carrier:</strong> ${esc((d.carrier ?? '').toUpperCase())}<br><strong>Tracking number:</strong> ${esc(d.trackingNumber ?? 'Not yet available')}</p>` : ''}
    <ul style="font-size:15px;line-height:1.6;padding-left:20px;">${items}</ul>
    ${d.carrierTrackingUrl ? button(d.carrierTrackingUrl, 'Track package') : ''}
    ${d.trackingUrl ? `<p style="font-size:14px;"><a href="${esc(d.trackingUrl)}" style="color:#23342E;">View your full order status</a></p>` : ''}`);
  const text = `${greet(d.customerName)}\n\n${intro}\n\nOrder number: ${d.orderNumber}\nCarrier: ${d.carrier ?? ''}\nTracking number: ${d.trackingNumber ?? 'Not yet available'}\n${d.carrierTrackingUrl ? `Track package: ${d.carrierTrackingUrl}\n` : ''}\nItems:\n${d.shippedLines.map((l) => `- ${l.name} (${l.color} / ${l.size}) x${l.quantity}`).join('\n')}\n\n${d.trackingUrl ? `Order status: ${d.trackingUrl}\n` : ''}`;
  return { subject, html, text };
}

export function cancellationEmail(brand: EmailBrand, d: OrderEmailData & { reason: string | null }): RenderedEmail {
  const subject = `Your order has been cancelled: ${d.orderNumber}`;
  const intro = 'Your order has been cancelled. If a refund applies, you will receive a separate refund confirmation.';
  const html = layout(brand, 'Order cancelled', `
    <p style="font-size:15px;line-height:1.6;">${esc(greet(d.customerName))}</p>
    <p style="font-size:15px;line-height:1.6;">${esc(intro)}</p>
    ${d.reason ? `<p style="font-size:15px;line-height:1.6;">${esc(d.reason)}</p>` : ''}
    <p style="font-size:15px;"><strong>Order number:</strong> ${esc(d.orderNumber)}</p>
    ${linesTable(d)}`);
  return { subject, html, text: `${greet(d.customerName)}\n\n${intro}\n${d.reason ?? ''}\n\nOrder number: ${d.orderNumber}\n\n${linesText(d)}` };
}

export function refundEmail(brand: EmailBrand, d: OrderEmailData & { refundCents: number; fullRefund: boolean }): RenderedEmail {
  const subject = `Refund issued for order ${d.orderNumber}`;
  const intro = `We've issued a ${d.fullRefund ? 'full' : 'partial'} refund of ${formatCents(d.refundCents, d.currency)} to your original payment method. Depending on your bank, it may take several business days to appear on your statement.`;
  const html = layout(brand, 'Refund issued', `
    <p style="font-size:15px;line-height:1.6;">${esc(greet(d.customerName))}</p>
    <p style="font-size:15px;line-height:1.6;">${esc(intro)}</p>
    <p style="font-size:15px;"><strong>Order number:</strong> ${esc(d.orderNumber)}</p>
    ${d.trackingUrl ? button(d.trackingUrl, 'View order') : ''}`);
  return { subject, html, text: `${greet(d.customerName)}\n\n${intro}\n\nOrder number: ${d.orderNumber}\n${d.trackingUrl ?? ''}` };
}

export function supportAcknowledgementEmail(brand: EmailBrand, d: { name: string; topic: string }): RenderedEmail {
  const subject = `We received your message`;
  const intro = `Thanks for contacting ${brand.storeName}. We've received your message about "${d.topic}" and will reply by email.`;
  const html = layout(brand, 'We received your message', `
    <p style="font-size:15px;line-height:1.6;">${esc(greet(d.name))}</p>
    <p style="font-size:15px;line-height:1.6;">${esc(intro)}</p>`);
  return { subject, html, text: `${greet(d.name)}\n\n${intro}\n` };
}

export function trackingLinkEmail(brand: EmailBrand, d: { orderNumber: string; trackingUrl: string }): RenderedEmail {
  const subject = `Your order status link: ${d.orderNumber}`;
  const intro = 'You asked for a link to check the status of your order. Use the button below; the link is private to you.';
  const html = layout(brand, 'Your order status link', `
    <p style="font-size:15px;line-height:1.6;">${esc(intro)}</p>
    <p style="font-size:15px;"><strong>Order number:</strong> ${esc(d.orderNumber)}</p>
    ${button(d.trackingUrl, 'View order status')}
    <p style="font-size:13px;color:#666;">If you didn't request this, you can ignore this email.</p>`);
  return { subject, html, text: `${intro}\n\nOrder number: ${d.orderNumber}\n${d.trackingUrl}\n` };
}

/** Internal operational alert for the owner. Contains no payment secrets. */
export function internalAlertEmail(brand: EmailBrand, d: { title: string; message: string; adminUrl: string | null }): RenderedEmail {
  const subject = `[${brand.storeName} alert] ${d.title}`;
  const html = layout(brand, d.title, `
    <p style="font-size:15px;line-height:1.6;white-space:pre-line;">${esc(d.message)}</p>
    ${d.adminUrl ? button(d.adminUrl, 'Open in admin') : ''}`);
  return { subject, html, text: `${d.title}\n\n${d.message}\n\n${d.adminUrl ?? ''}` };
}

export function supportForwardEmail(brand: EmailBrand, d: { name: string; email: string; orderNumber: string | null; topic: string; message: string }): RenderedEmail {
  const subject = `[${brand.storeName} support] ${d.topic}${d.orderNumber ? ` (${d.orderNumber})` : ''}`;
  const html = layout(brand, 'New customer message', `
    <p style="font-size:15px;"><strong>From:</strong> ${esc(d.name)} &lt;${esc(d.email)}&gt;<br><strong>Order:</strong> ${esc(d.orderNumber ?? 'n/a')}<br><strong>Topic:</strong> ${esc(d.topic)}</p>
    <p style="font-size:15px;line-height:1.6;white-space:pre-line;">${esc(d.message)}</p>`);
  return { subject, html, text: `From: ${d.name} <${d.email}>\nOrder: ${d.orderNumber ?? 'n/a'}\nTopic: ${d.topic}\n\n${d.message}` };
}
