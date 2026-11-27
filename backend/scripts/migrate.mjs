#!/usr/bin/env node
/**
 * Migrates the production or the development database.
 *
 *   npm run prisma:migrate -p            production (DATABASE_URL_PROD): prisma migrate deploy
 *   npm run prisma:migrate -d            development (DATABASE_URL_DEV): prisma migrate dev
 *   npm run prisma:migrate -- --prod     the same, spelled out
 *   npm run prisma:migrate -- --dev --name add_recipes
 *
 * Production only ever gets `migrate deploy`, which applies the pending
 * migrations; `migrate dev` can reset a database. It asks first (`--yes`
 * skips the question, for scripts).
 *
 * npm keeps -p (--parseable) and -d (--loglevel info) for itself and does
 * not pass them on, so they are read from what npm sets for them.
 */
import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { config } from 'dotenv';

config({ quiet: true });

const args = process.argv.slice(2);
const has = (...flags) => flags.some((f) => args.includes(f));
const prod = has('-p', '--prod') || process.env.npm_config_parseable === 'true';
const dev = has('-d', '--dev') || process.env.npm_config_loglevel === 'info';
const rest = args.filter((a) => !['-p', '--prod', '-d', '--dev', '--yes'].includes(a));

if (prod === dev) {
  console.error('Say which database: npm run prisma:migrate -p (production) or -d (development).');
  process.exit(1);
}

const name = prod ? 'DATABASE_URL_PROD' : 'DATABASE_URL_DEV';
const url = process.env[name];
if (!url) {
  console.error(`${name} is not set in backend/.env.`);
  process.exit(1);
}
/** Where it goes, without the password. */
const host = (() => {
  try {
    const { hostname, port, pathname } = new URL(url);
    return `${hostname}${port ? `:${port}` : ''}${pathname}`;
  } catch {
    return '(unreadable address)';
  }
})();

if (prod && !has('--yes')) {
  if (!process.stdin.isTTY) {
    console.error('Migrating production needs a terminal to confirm, or --yes.');
    process.exit(1);
  }
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await prompt.question(`Apply pending migrations to PRODUCTION (${host})? [y/N] `);
  prompt.close();
  if (!/^y(es)?$/i.test(answer.trim())) {
    console.log('Nothing was changed.');
    process.exit(0);
  }
}

console.log(`${prod ? 'Production' : 'Development'}: ${host}`);
const command = prod ? ['migrate', 'deploy', ...rest] : ['migrate', 'dev', ...rest];
const result = spawnSync('npx', ['prisma', ...command], {
  stdio: 'inherit',
  // prisma.config.ts reads DATABASE_URL; dotenv leaves a value that is already set alone.
  env: { ...process.env, DATABASE_URL: url },
});
process.exit(result.status ?? 1);
