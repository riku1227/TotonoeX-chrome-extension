import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const browserPath = chromium.executablePath();
if (!existsSync(browserPath)) {
  console.error('Run npx playwright install chromium before starting the development browser.');
  process.exit(1);
}

const extension = fileURLToPath(new URL('../extension', import.meta.url));
const profile = join(homedir(), '.totonoex-dev-profile');
const debugPort = process.env.TOTONOEX_DEV_PORT || '9222';
mkdirSync(profile, { recursive: true, mode: 0o700 });

const browser = spawn(browserPath, [
  `--user-data-dir=${profile}`,
  `--load-extension=${extension}`,
  `--remote-debugging-port=${debugPort}`,
  '--no-first-run',
  '--no-default-browser-check',
  'https://x.com/home',
], { detached: true, stdio: 'ignore' });

browser.once('error', (error) => {
  console.error(`Could not start the development browser: ${error.message}`);
  process.exitCode = 1;
});
browser.unref();
