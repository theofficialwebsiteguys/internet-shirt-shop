import { Sequelize } from 'sequelize';
import { SequelizeStorage, Umzug } from 'umzug';
import * as m0001 from './migrations/20261217-0001-core-schema.js';
import * as m0002 from './migrations/20261217-0002-orders-payments-fulfillment.js';
import * as m0003 from './migrations/20261217-0003-operations.js';

export interface MigrationContext {
  context: Sequelize;
}

/**
 * Migrations are listed explicitly (not globbed) so the same code works under tsx in
 * development and as compiled JavaScript on Heroku. Append new migrations to this list.
 */
const MIGRATIONS = [
  { name: '20261217-0001-core-schema', module: m0001 },
  { name: '20261217-0002-orders-payments-fulfillment', module: m0002 },
  { name: '20261217-0003-operations', module: m0003 },
];

export function createMigrator(sequelize: Sequelize, log: (msg: string) => void = () => {}) {
  return new Umzug<Sequelize>({
    migrations: MIGRATIONS.map(({ name, module }) => ({
      name,
      // Each migration is a single multi-statement SQL string. PostgreSQL executes a
      // multi-statement simple query as one implicit transaction, so a failure leaves no partial schema.
      up: async ({ context }) => module.up({ context }),
      down: async ({ context }) => module.down({ context }),
    })),
    context: sequelize,
    storage: new SequelizeStorage({ sequelize, tableName: 'schema_migrations' }),
    logger: { info: (m) => log(JSON.stringify(m)), warn: (m) => log(JSON.stringify(m)), error: (m) => log(JSON.stringify(m)), debug: () => {} },
  });
}
