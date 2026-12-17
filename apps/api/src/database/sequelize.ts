import { Sequelize } from 'sequelize';
import { getConfig } from '../config/env.js';
import { logger } from '../utils/logger.js';
import { initModels } from './models/index.js';

let instance: Sequelize | null = null;

/**
 * Shared Sequelize instance. Schema changes are made exclusively through migrations;
 * `sequelize.sync()` is never called (it can drop or alter production data).
 */
export function getSequelize(): Sequelize {
  if (instance) return instance;
  const config = getConfig();
  instance = new Sequelize(config.database.url, {
    dialect: 'postgres',
    logging: process.env['DB_LOG_SQL'] === 'true' ? (sql) => logger.debug(sql) : false,
    timezone: '+00:00',
    pool: { max: Number(process.env['DB_POOL_MAX'] ?? 10), min: 0, idle: 10_000, acquire: 30_000 },
    dialectOptions: config.database.ssl
      ? { ssl: { require: true, rejectUnauthorized: false } } // Heroku Postgres uses self-managed certificates.
      : {},
    define: { underscored: true, timestamps: true },
  });
  initModels(instance);
  return instance;
}

export async function closeSequelize(): Promise<void> {
  if (instance) {
    await instance.close();
    instance = null;
  }
}
