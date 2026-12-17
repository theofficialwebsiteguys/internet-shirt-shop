import type { NextFunction, Request, Response } from 'express';
import { parseCookie, stringifySetCookie } from 'cookie';
import { Op } from 'sequelize';
import { getConfig } from '../../config/env.js';
import { AdminSession, AdminUser } from '../../database/models/index.js';
import { hashPassword, randomToken, safeEqual, sha256Hex, verifyPassword } from '../../utils/crypto.js';
import { AppError, badRequest, forbidden, unauthorized } from '../../utils/errors.js';
import { audit } from '../admin/audit.service.js';
import { clientIp } from '../../middleware/common.js';

/**
 * Admin authentication.
 * - Passwords: scrypt (utils/crypto.ts). Minimum 12 characters.
 * - Sessions: random 256-bit token in an HttpOnly cookie; only its SHA-256 is stored.
 *   12h idle timeout (sliding), 7-day absolute lifetime, revocable.
 * - CSRF: synchronizer token returned by /me and login, required in X-CSRF-Token on every
 *   state-changing admin request, plus an Origin check.
 * - Brute force: per-IP rate limit at the route + per-account lockout after repeated failures.
 */

export const SESSION_COOKIE = 'iss_admin_session';
const IDLE_MS = 12 * 60 * 60 * 1000;
const ABSOLUTE_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_FAILED = 8;
const LOCK_MS = 15 * 60 * 1000;
export const MIN_PASSWORD_LENGTH = 12;

// Pre-computed hash so unknown-email logins take as long as real ones (no user enumeration by timing).
let dummyHash: Promise<string> | null = null;

export interface AdminProfile {
  id: string;
  email: string;
  name: string;
  role: string;
}

function profile(u: AdminUser): AdminProfile {
  return { id: u.id, email: u.email, name: u.name, role: u.role };
}

function cookieOptions(maxAgeSeconds: number) {
  const config = getConfig();
  return {
    httpOnly: true,
    secure: config.isProduction,
    sameSite: 'lax' as const,
    path: '/api',
    maxAge: maxAgeSeconds,
  };
}

export async function login(req: Request, res: Response, email: string, password: string): Promise<{ user: AdminProfile; csrfToken: string }> {
  const normalized = email.trim().toLowerCase();
  const user = await AdminUser.scope('withPassword').findOne({ where: { email: normalized } });
  const ip = clientIp(req);

  if (!user) {
    await verifyPassword(password, await (dummyHash ??= hashPassword(randomToken(16))));
    throw unauthorized('Incorrect email or password.');
  }
  if (user.lockedUntil && user.lockedUntil.getTime() > Date.now()) {
    throw new AppError(429, 'account_locked', 'Too many failed attempts. Try again later.');
  }
  const ok = await verifyPassword(password, user.passwordHash);
  if (!ok || !user.isActive) {
    const failed = user.failedLoginCount + 1;
    await user.update({ failedLoginCount: failed, lockedUntil: failed >= MAX_FAILED ? new Date(Date.now() + LOCK_MS) : null });
    await audit({ type: 'admin', id: user.id, ip }, 'auth.login_failed', 'admin_user', user.id, { failed });
    throw unauthorized('Incorrect email or password.');
  }

  await user.update({ failedLoginCount: 0, lockedUntil: null, lastLoginAt: new Date() });
  const token = randomToken(32);
  const csrfToken = randomToken(24);
  const now = Date.now();
  await AdminSession.create({
    adminUserId: user.id,
    tokenHash: sha256Hex(token),
    csrfToken,
    ipAddress: ip,
    userAgent: (req.headers['user-agent'] ?? '').slice(0, 500),
    expiresAt: new Date(now + IDLE_MS),
    absoluteExpiresAt: new Date(now + ABSOLUTE_MS),
    revokedAt: null,
  });
  res.setHeader('Set-Cookie', stringifySetCookie({ name: SESSION_COOKIE, value: token, ...cookieOptions(ABSOLUTE_MS / 1000) }));
  await audit({ type: 'admin', id: user.id, ip }, 'auth.login', 'admin_user', user.id);
  return { user: profile(user), csrfToken };
}

export async function logout(req: Request, res: Response): Promise<void> {
  const token = readToken(req);
  if (token) await AdminSession.update({ revokedAt: new Date() }, { where: { tokenHash: sha256Hex(token), revokedAt: null } });
  res.setHeader('Set-Cookie', stringifySetCookie({ name: SESSION_COOKIE, value: '', ...cookieOptions(0), maxAge: 0 }));
}

function readToken(req: Request): string | null {
  const header = req.headers.cookie;
  if (!header) return null;
  const value = parseCookie(header)[SESSION_COOKIE];
  return value && /^[A-Za-z0-9_-]{40,64}$/.test(value) ? value : null;
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Authenticates every private endpoint and enforces CSRF on state-changing requests. */
export async function requireAdmin(req: Request, _res: Response, next: NextFunction): Promise<void> {
  const token = readToken(req);
  if (!token) throw unauthorized();
  const session = await AdminSession.findOne({
    where: { tokenHash: sha256Hex(token), revokedAt: null, expiresAt: { [Op.gt]: new Date() }, absoluteExpiresAt: { [Op.gt]: new Date() } },
    include: [{ model: AdminUser, as: 'adminUser' }],
  });
  const user = session?.adminUser;
  if (!session || !user || !user.isActive) throw unauthorized('Your session has expired. Please sign in again.');

  if (!SAFE_METHODS.has(req.method)) {
    const header = req.headers['x-csrf-token'];
    if (typeof header !== 'string' || !safeEqual(header, session.csrfToken)) throw forbidden('Security token missing or invalid. Refresh the page and try again.');
    const origin = req.headers.origin;
    if (origin && !getConfig().corsOrigins.includes(origin) && origin !== getConfig().apiUrl) throw forbidden('Request origin not allowed.');
  }

  // Sliding idle expiry, written at most once every 5 minutes.
  if (Date.now() - session.lastSeenAt.getTime() > 5 * 60 * 1000) {
    await session.update({ lastSeenAt: new Date(), expiresAt: new Date(Math.min(Date.now() + IDLE_MS, session.absoluteExpiresAt.getTime())) });
  }
  req.admin = { id: user.id, email: user.email, name: user.name, role: user.role, sessionId: session.id, csrfToken: session.csrfToken };
  next();
}

export function assertPasswordStrength(password: string): void {
  if (password.length < MIN_PASSWORD_LENGTH) throw badRequest(`Passwords must be at least ${MIN_PASSWORD_LENGTH} characters.`);
  if (password.length > 256) throw badRequest('Password too long.');
}

export async function changePassword(adminId: string, currentPassword: string, newPassword: string, currentSessionId: string): Promise<void> {
  assertPasswordStrength(newPassword);
  const user = await AdminUser.scope('withPassword').findByPk(adminId);
  if (!user || !(await verifyPassword(currentPassword, user.passwordHash))) throw unauthorized('Current password is incorrect.');
  await user.update({ passwordHash: await hashPassword(newPassword) });
  // Revoke every other session.
  await AdminSession.update({ revokedAt: new Date() }, { where: { adminUserId: adminId, revokedAt: null, id: { [Op.ne]: currentSessionId } } });
  await audit({ type: 'admin', id: adminId }, 'auth.password_changed', 'admin_user', adminId);
}

export async function createAdminUser(email: string, name: string, password: string, role: 'owner' | 'admin' = 'owner'): Promise<AdminUser> {
  assertPasswordStrength(password);
  return AdminUser.create({ email, name, passwordHash: await hashPassword(password), role, lockedUntil: null, lastLoginAt: null });
}
