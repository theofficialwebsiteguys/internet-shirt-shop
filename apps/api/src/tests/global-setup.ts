import { Sequelize } from 'sequelize';
import { createMigrator } from '../database/migrator.js';

/** Rebuilds the test database schema from migrations (exercising down + up) once per run. */
export default async function globalSetup() {
  const url = process.env['TEST_DATABASE_URL'] ?? 'postgres://iss:iss_local_dev_only@localhost:5433/iss_test';
  const dbName = new URL(url).pathname.slice(1);
  if (!/_test$/.test(dbName)) throw new Error(`Refusing to run tests against "${dbName}": the test database name must end in _test.`);
  const sequelize = new Sequelize(url, { logging: false, dialect: 'postgres' });
  try {
    await sequelize.authenticate();
  } catch (err) {
    throw new Error(`Cannot connect to the test database (${dbName}). Start it with "npm run db:up". ${(err as Error).message}`);
  }
  await sequelize.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  const migrator = createMigrator(sequelize);
  await migrator.up();
  await migrator.down({ to: 0 });
  await migrator.up();
  await sequelize.close();
}
