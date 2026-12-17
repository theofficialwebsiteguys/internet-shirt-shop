import { describe, expect, it } from 'vitest';
import { buildConfig, ConfigError } from '../../config/env.js';
import { canTransitionToPaid, derivePaymentStatus, nextFulfillmentStatus } from '../../modules/orders/order-state.js';
import { deriveTrackingToken, hashTrackingToken, isPlausibleTrackingToken } from '../../modules/orders/tracking-token.js';
import { hashPassword, safeEqual, verifyPassword } from '../../utils/crypto.js';
import { redact } from '../../utils/logger.js';

describe('order state machine', () => {
  it('never moves fulfillment backwards on stale data', () => {
    expect(nextFulfillmentStatus('shipped', 'in_production', true)).toBe('shipped');
    expect(nextFulfillmentStatus('in_production', 'shipped', false)).toBe('shipped');
  });
  it('accepts cancellation only from an authoritative read and never after shipping', () => {
    expect(nextFulfillmentStatus('awaiting_approval', 'cancelled', false)).toBe('awaiting_approval');
    expect(nextFulfillmentStatus('awaiting_approval', 'cancelled', true)).toBe('cancelled');
    expect(nextFulfillmentStatus('partially_shipped', 'cancelled', true)).toBe('partially_shipped');
    expect(nextFulfillmentStatus('cancelled', 'shipped', true)).toBe('cancelled');
  });
  it('derives payment status from refunds and disputes', () => {
    const base = { paid: true, totalCents: 3094, disputeOpen: false, fallback: 'pending' as const };
    expect(derivePaymentStatus({ ...base, refundedCents: 0 })).toBe('paid');
    expect(derivePaymentStatus({ ...base, refundedCents: 1000 })).toBe('partially_refunded');
    expect(derivePaymentStatus({ ...base, refundedCents: 3094 })).toBe('refunded');
    expect(derivePaymentStatus({ ...base, refundedCents: 0, disputeOpen: true })).toBe('disputed');
  });
  it('never returns a paid order to unpaid', () => {
    expect(canTransitionToPaid('paid')).toBe(false);
    expect(canTransitionToPaid('expired')).toBe(true);
  });
});

describe('tracking tokens', () => {
  it('are high-entropy, deterministic per version, and stored only as hashes', () => {
    const t1 = deriveTrackingToken('11111111-1111-4111-8111-111111111111', 1);
    const t2 = deriveTrackingToken('11111111-1111-4111-8111-111111111111', 2);
    expect(t1).toHaveLength(43);
    expect(t1).not.toBe(t2);
    expect(isPlausibleTrackingToken(t1)).toBe(true);
    expect(isPlausibleTrackingToken('MOCK-100001')).toBe(false);
    expect(hashTrackingToken(t1)).not.toContain(t1);
  });
});

describe('password hashing', () => {
  it('uses salted scrypt and verifies correctly', async () => {
    const a = await hashPassword('a-long-enough-password');
    const b = await hashPassword('a-long-enough-password');
    expect(a).not.toBe(b);
    expect(a.startsWith('scrypt$')).toBe(true);
    expect(await verifyPassword('a-long-enough-password', a)).toBe(true);
    expect(await verifyPassword('wrong-password-value', a)).toBe(false);
    expect(safeEqual('abc', 'abd')).toBe(false);
  });
});

describe('log redaction', () => {
  it('masks secrets, tokens and email addresses', () => {
    const out = JSON.stringify(redact({ apiToken: 'secret-value', authorization: 'Bearer x', note: 'customer jane@example.com', key: 'sk_live_abc123' }));
    expect(out).not.toContain('secret-value');
    expect(out).not.toContain('jane@example.com');
    expect(out).not.toContain('sk_live_abc123');
  });
});

describe('configuration safety', () => {
  const prod = {
    NODE_ENV: 'production',
    DATABASE_URL: 'postgres://u:p@h/db',
    APP_URL: 'https://shop.example.com',
    API_URL: 'https://api.example.com',
    SESSION_SECRET: 'x'.repeat(40),
    TRACKING_TOKEN_SECRET: 'y'.repeat(40),
    PAYMENTS_MODE: 'stripe',
    STRIPE_SECRET_KEY: 'sk_live_123',
    STRIPE_WEBHOOK_SECRET: 'whsec_123',
    FULFILLMENT_MODE: 'manual',
    PRINTIFY_API_TOKEN: 't',
    PRINTIFY_SHOP_ID: '1',
    PRINTIFY_WEBHOOK_SECRET: 's',
    EMAIL_PROVIDER: 'resend',
    RESEND_API_KEY: 're_123',
    EMAIL_FROM: 'Shop <orders@example.com>',
  };
  it('accepts a complete production configuration with simulation tools disabled', () => {
    const c = buildConfig(prod);
    expect(c.devToolsEnabled).toBe(false);
    expect(c.fulfillment.pausedByEnvironment).toBe(true); // FULFILLMENT_PAUSED defaults to true
  });
  it('refuses mock payments, mock email, weak secrets and live keys with mock fulfillment in production', () => {
    expect(() => buildConfig({ ...prod, PAYMENTS_MODE: 'mock' })).toThrow(ConfigError);
    expect(() => buildConfig({ ...prod, EMAIL_PROVIDER: 'mock' })).toThrow(ConfigError);
    expect(() => buildConfig({ ...prod, SESSION_SECRET: 'short' })).toThrow(ConfigError);
    expect(() => buildConfig({ ...prod, FULFILLMENT_MODE: 'mock' })).toThrow(ConfigError);
  });
  it('refuses live Stripe keys outside production', () => {
    expect(() => buildConfig({ ...prod, NODE_ENV: 'development' })).toThrow(/Live Stripe keys/);
  });
  it('never includes secret values in configuration errors', () => {
    expect(() => buildConfig({ ...prod, STRIPE_SECRET_KEY: 'not-a-key-SECRETVALUE' })).toThrow(ConfigError);
    try {
      buildConfig({ ...prod, STRIPE_SECRET_KEY: 'not-a-key-SECRETVALUE' });
    } catch (err) {
      expect((err as Error).message).not.toContain('SECRETVALUE');
    }
  });
});
