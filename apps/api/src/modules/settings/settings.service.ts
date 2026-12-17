import type { Transaction } from 'sequelize';
import { StoreSetting } from '../../database/models/index.js';
import { DEFAULT_SETTINGS, type SettingsKey, type SettingsMap } from './settings.defaults.js';

/**
 * Typed access to `store_settings` with defaults. Stored values are shallow-merged over defaults
 * so new fields added in code appear automatically without a data migration.
 */

const CACHE_TTL_MS = 5_000;
const cache = new Map<SettingsKey, { value: unknown; at: number }>();

function mergeWithDefault<K extends SettingsKey>(key: K, stored: unknown): SettingsMap[K] {
  const def = DEFAULT_SETTINGS[key];
  if (stored === undefined || stored === null) return structuredClone(def);
  if (Array.isArray(def)) return stored as SettingsMap[K];
  if (typeof def === 'object' && typeof stored === 'object' && !Array.isArray(stored)) {
    if (key === 'policies') {
      // Merge per policy so newly added draft pages appear.
      return { ...structuredClone(def), ...(stored as object) } as SettingsMap[K];
    }
    return { ...structuredClone(def), ...(stored as object) } as SettingsMap[K];
  }
  return stored as SettingsMap[K];
}

export async function getSetting<K extends SettingsKey>(key: K, opts: { fresh?: boolean; transaction?: Transaction } = {}): Promise<SettingsMap[K]> {
  const hit = cache.get(key);
  if (!opts.fresh && !opts.transaction && hit && Date.now() - hit.at < CACHE_TTL_MS) {
    return structuredClone(hit.value) as SettingsMap[K];
  }
  const row = await StoreSetting.findByPk(key, { transaction: opts.transaction });
  const value = mergeWithDefault(key, row?.value);
  if (!opts.transaction) cache.set(key, { value, at: Date.now() });
  return structuredClone(value);
}

export async function setSetting<K extends SettingsKey>(
  key: K,
  value: SettingsMap[K],
  opts: { adminId?: string | null; transaction?: Transaction } = {},
): Promise<SettingsMap[K]> {
  await StoreSetting.upsert(
    { key, value, updatedByAdminId: opts.adminId ?? null },
    { transaction: opts.transaction },
  );
  cache.delete(key);
  return value;
}

export async function patchSetting<K extends SettingsKey>(
  key: K,
  patch: Partial<SettingsMap[K]>,
  opts: { adminId?: string | null; transaction?: Transaction } = {},
): Promise<SettingsMap[K]> {
  const current = await getSetting(key, { fresh: true, transaction: opts.transaction });
  const next = { ...(current as object), ...(patch as object) } as SettingsMap[K];
  return setSetting(key, next, opts);
}

export function clearSettingsCache(): void {
  cache.clear();
}
