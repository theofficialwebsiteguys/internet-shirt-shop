import { Op, QueryTypes } from 'sequelize';
import { getSequelize } from '../../database/sequelize.js';
import { Customer, Order } from '../../database/models/index.js';
import { notFound } from '../../utils/errors.js';
import { audit, type AuditActor } from '../admin/audit.service.js';

/** Guest-checkout customers, created from verified payments. No customer accounts or passwords. */
export async function listCustomers(q: string | undefined, mode: string | undefined, page: number, pageSize: number) {
  const where: string[] = [];
  const replacements: Record<string, unknown> = { limit: pageSize, offset: (page - 1) * pageSize };
  if (q) {
    where.push(`(c.email ILIKE :q OR c.full_name ILIKE :q)`);
    replacements['q'] = `%${q.trim().replace(/[%_]/g, '\\$&')}%`;
  }
  if (mode) {
    where.push('c.mode = :mode');
    replacements['mode'] = mode;
  }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const rows = await getSequelize().query(
    `SELECT c.id, c.email, c.full_name AS "fullName", c.phone, c.mode, c.created_at AS "createdAt",
            COUNT(o.id) FILTER (WHERE o.payment_status IN ('paid','partially_refunded','refunded','disputed')) AS "orderCount",
            COALESCE(SUM(o.total_cents - o.refunded_cents) FILTER (WHERE o.payment_status IN ('paid','partially_refunded','refunded','disputed')), 0) AS "totalSpentCents",
            MAX(o.paid_at) AS "lastOrderAt"
       FROM customers c LEFT JOIN orders o ON o.customer_id = c.id
       ${clause}
      GROUP BY c.id ORDER BY MAX(o.paid_at) DESC NULLS LAST, c.created_at DESC
      LIMIT :limit OFFSET :offset`,
    { type: QueryTypes.SELECT, replacements },
  );
  const [count] = await getSequelize().query<{ n: string }>(`SELECT COUNT(*) AS n FROM customers c ${clause}`, { type: QueryTypes.SELECT, replacements });
  return {
    total: Number(count?.n ?? 0),
    page,
    pageSize,
    customers: (rows as Array<Record<string, unknown>>).map((r) => ({ ...r, orderCount: Number(r['orderCount']), totalSpentCents: Number(r['totalSpentCents']) })),
  };
}

export async function getCustomer(id: string) {
  const customer = await Customer.findByPk(id);
  if (!customer) throw notFound('Customer not found.');
  const orders = await Order.findAll({
    where: { customerId: id, paymentStatus: { [Op.ne]: 'pending' } },
    order: [['createdAt', 'DESC']],
    attributes: ['id', 'orderNumber', 'createdAt', 'totalCents', 'refundedCents', 'paymentStatus', 'fulfillmentStatus', 'currency'],
  });
  const totalSpentCents = orders
    .filter((o) => ['paid', 'partially_refunded', 'refunded', 'disputed'].includes(o.paymentStatus))
    .reduce((s, o) => s + o.totalCents - o.refundedCents, 0);
  return { customer, orders, totalSpentCents };
}

export async function updateCustomerNotes(id: string, notes: string | null, actor: AuditActor) {
  const customer = await Customer.findByPk(id);
  if (!customer) throw notFound('Customer not found.');
  await customer.update({ notes });
  await audit(actor, 'customer.notes_updated', 'customer', id, {});
}
