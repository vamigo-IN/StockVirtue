// Prisma CLI settings: `prisma generate` (postinstall) and `prisma migrate
// deploy` read this file. Since Prisma 7 the CLI no longer loads .env by
// itself and the schema no longer carries the database URL, so both are here.
// Run the CLI from this folder (backend/), where .env lives.
import { config } from 'dotenv';
import { defineConfig, env } from 'prisma/config';

config({ quiet: true });

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: env('DATABASE_URL') },
});
