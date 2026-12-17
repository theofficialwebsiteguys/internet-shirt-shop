import { getConfig } from '../../config/env.js';
import { createMigrator } from '../migrator.js';
import { closeSequelize, getSequelize } from '../sequelize.js';

/** Usage: migrate.ts up | down | status */
async function main() {
  const command = process.argv[2] ?? 'up';
  const config = getConfig();
  const migrator = createMigrator(getSequelize(), (m) => {
    const parsed = JSON.parse(m) as { event?: string; name?: string };
    if (parsed.event && parsed.name) console.log(`  ${parsed.event}: ${parsed.name}`);
  });
  console.log(`Database migrations (${config.env})`);
  if (command === 'up') {
    const applied = await migrator.up();
    console.log(applied.length ? `Applied ${applied.length} migration(s).` : 'Database is up to date.');
  } else if (command === 'down') {
    if (config.isProduction && process.env['ALLOW_PRODUCTION_ROLLBACK'] !== 'true') {
      throw new Error('Refusing to roll back a production database. Set ALLOW_PRODUCTION_ROLLBACK=true only after taking a backup.');
    }
    const reverted = await migrator.down();
    console.log(reverted.length ? `Reverted ${reverted.map((m) => m.name).join(', ')}.` : 'Nothing to revert.');
  } else if (command === 'status') {
    const executed = await migrator.executed();
    const pending = await migrator.pending();
    for (const m of executed) console.log(`  [x] ${m.name}`);
    for (const m of pending) console.log(`  [ ] ${m.name}`);
    console.log(`${executed.length} applied, ${pending.length} pending.`);
  } else {
    throw new Error(`Unknown command "${command}". Use up, down or status.`);
  }
}

main()
  .then(() => closeSequelize())
  .catch(async (err) => {
    console.error(err instanceof Error ? err.message : err);
    await closeSequelize().catch(() => {});
    process.exit(1);
  });
