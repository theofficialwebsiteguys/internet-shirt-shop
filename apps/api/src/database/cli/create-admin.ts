import { parseArgs } from 'node:util';
import { getConfig } from '../../config/env.js';
import { AdminSession, AdminUser } from '../models/index.js';
import { assertPasswordStrength, createAdminUser } from '../../modules/auth/auth.service.js';
import { generatePassword, hashPassword } from '../../utils/crypto.js';
import { closeSequelize, getSequelize } from '../sequelize.js';

/**
 * Admin bootstrap. There are no default credentials anywhere in the codebase.
 *
 *   npm run admin:create -- --email owner@example.com --name "Store Owner"
 *   npm run admin:create -- --email owner@example.com --reset-password
 *
 * The password comes from ADMIN_BOOTSTRAP_PASSWORD if set, otherwise a strong random password is
 * generated and printed ONCE. Change it after first login (Admin > Settings > Account).
 */
async function main() {
  const { values } = parseArgs({
    options: {
      email: { type: 'string' },
      name: { type: 'string' },
      'reset-password': { type: 'boolean', default: false },
    },
  });
  getConfig();
  const email = (values.email ?? process.env['ADMIN_BOOTSTRAP_EMAIL'] ?? '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Provide --email or ADMIN_BOOTSTRAP_EMAIL.');
  const fromEnv = process.env['ADMIN_BOOTSTRAP_PASSWORD'];
  const password = fromEnv && fromEnv.length > 0 ? fromEnv : generatePassword();
  assertPasswordStrength(password);

  await getSequelize().authenticate();
  const existing = await AdminUser.findOne({ where: { email } });
  if (existing) {
    if (!values['reset-password']) throw new Error(`An admin with email ${email} already exists. Use --reset-password to set a new password.`);
    await AdminUser.scope('withPassword').update(
      { passwordHash: await hashPassword(password), failedLoginCount: 0, lockedUntil: null, isActive: true },
      { where: { id: existing.id } },
    );
    await AdminSession.update({ revokedAt: new Date() }, { where: { adminUserId: existing.id, revokedAt: null } });
    console.log(`Password reset for ${email}. All existing sessions were signed out.`);
  } else {
    const count = await AdminUser.count();
    await createAdminUser(email, values.name?.trim() || 'Store Owner', password, count === 0 ? 'owner' : 'admin');
    console.log(`Created ${count === 0 ? 'owner' : 'admin'} account for ${email}.`);
  }
  if (!fromEnv) {
    console.log('\nGenerated password (shown once; store it in a password manager):\n');
    console.log(`  ${password}\n`);
  } else {
    console.log('Password taken from ADMIN_BOOTSTRAP_PASSWORD. Remove that variable from the environment now.');
  }
}

main()
  .then(() => closeSequelize())
  .catch(async (err) => {
    console.error(err instanceof Error ? err.message : err);
    await closeSequelize().catch(() => {});
    process.exit(1);
  });
