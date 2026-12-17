import { getConfig } from '../../config/env.js';
import { getPrintifyCatalog } from '../../integrations/registry.js';
import { seedInitialData } from '../seed-data.js';
import { closeSequelize, getSequelize } from '../sequelize.js';

/** Seeds initial data (see database/seed-data.ts). */
async function main() {
  const config = getConfig();
  console.log(`Seeding (${config.env}, catalog source: ${getPrintifyCatalog().isMock ? 'MOCK' : 'Printify (drafts only, no API calls)'})`);
  await getSequelize().authenticate();
  await seedInitialData((m) => console.log(m));
  console.log('Seed complete.');
}

main()
  .then(() => closeSequelize())
  .catch(async (err) => {
    console.error(err instanceof Error ? err.stack ?? err.message : err);
    await closeSequelize().catch(() => {});
    process.exit(1);
  });
