import { getConfig } from '../../config/env.js';
import { randomToken } from '../../utils/crypto.js';
import { serviceUnavailable } from '../../utils/errors.js';
import { audit } from '../admin/audit.service.js';
import { queueEmail } from '../notifications/notification.service.js';
import { getSetting } from '../settings/settings.service.js';

export const SUPPORT_TOPICS = ['Order status', 'Sizing', 'Returns or exchanges', 'Damaged or incorrect item', 'Wholesale or other', 'Other'] as const;

export interface ContactInput {
  name: string;
  email: string;
  orderNumber?: string | null;
  topic: (typeof SUPPORT_TOPICS)[number];
  message: string;
}

/**
 * Contact form: forwards the message to the business inbox (reply-to = customer) and sends the
 * customer a short acknowledgement. Messages are not stored beyond the email ledger.
 */
export async function submitContact(input: ContactInput, ip: string | null): Promise<void> {
  const business = await getSetting('business');
  const inbox = business.contactEmail ?? getConfig().email.ownerAlertEmail;
  if (!inbox) throw serviceUnavailable('The contact form is not available yet. Please try again later.');
  const ref = randomToken(9);
  await queueEmail({
    type: 'support_forward',
    category: 'internal',
    recipient: inbox,
    dedupeKey: `support_forward:${ref}`,
    payload: { name: input.name, email: input.email, orderNumber: input.orderNumber ?? null, topic: input.topic, message: input.message },
  });
  await queueEmail({
    type: 'support_acknowledgement',
    recipient: input.email,
    // One acknowledgement per address per hour prevents the form from being used to spam a third party.
    dedupeKey: `support_ack:${input.email.toLowerCase()}:${new Date().toISOString().slice(0, 13)}`,
    payload: { name: input.name, topic: input.topic },
  });
  await audit({ type: 'customer', ip }, 'support.contact_submitted', 'support', ref, { topic: input.topic, hasOrderNumber: Boolean(input.orderNumber) });
}
