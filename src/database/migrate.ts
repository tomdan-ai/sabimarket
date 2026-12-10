import { DataSource } from 'typeorm';
import { Initial1760000000000 } from './migrations/1760000000000-initial.js';

/** Release-step migration runner: `pnpm build && pnpm db:migrate`. */
const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is required');
  process.exit(1);
}
const ds = new DataSource({ type: 'postgres', url, migrations: [Initial1760000000000] });
await ds.initialize();
const ran = await ds.runMigrations({ transaction: 'each' });
console.log(`Applied ${ran.length} migration(s)`);
await ds.destroy();
