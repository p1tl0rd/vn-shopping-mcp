#!/usr/bin/env node
/**
 * The `shopee-mcp` / `vn-shopping-mcp` CLI. With no subcommand it serves MCP
 * over stdio; subcommands handle browser setup, Shopee login, and diagnostics.
 * Each command is imported lazily so `--help` doesn't load the browser stack.
 */
// Before any command loads: session.js reads its settings from the environment.
import './setup.js';
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf-8')) as {
  version: string;
  engines: { node: string };
};

const HELP = `vn-shopping-mcp ${pkg.version}: 100% free open-source MCP server for Shopee VN, Chợ Tốt, Lazada VN & TikTok Shop VN.

Usage:
  node build/cli.js            Start the MCP server over stdio (your MCP client runs this)
  node build/cli.js install    Download the free open-source Apostate Chromium browser now
                               (add --prune to delete old browser builds a previous version left behind)
  node build/cli.js login      Open a browser window and sign in to Shopee VN once
  node build/cli.js doctor     Check your setup (add --login to also check the saved session)
  node build/cli.js --help     Show this help
  node build/cli.js --version  Print the version

Tip: set SHOPEE_BROWSER=chrome to use your already-installed Google Chrome instead of downloading Apostate.
With an MCP client running, ask your agent to call \`login\` instead: it uses the server's own window.`;

async function install(prune: boolean): Promise<void> {
  const { BROWSER_ENGINE, PROFILE_DIR } = await import('./browser/session.js');
  if (BROWSER_ENGINE === 'chrome') {
    console.log(
      'SHOPEE_BROWSER=chrome is active: Shopee will use your system Google Chrome via Patchright (no download needed).',
    );
    return;
  }

  const { discoverBinary, ensureBinary, CHROMIUM_VERSION } = await import('@heretic-tech/apostate');
  const existing = await discoverBinary();
  if (existing) {
    console.log(
      `Apostate Chromium ${existing.chromium_version ?? CHROMIUM_VERSION} is already installed:\n  ${existing.executable}`,
    );
  } else {
    const binaryPath = await ensureBinary();
    console.log(
      `\n✅ Apostate Chromium (${CHROMIUM_VERSION}, 100% free open-source, no key needed) installed:\n  ${binaryPath}\n\n` +
        'Next: add vn-shopping-mcp to your MCP client, then run `node build/cli.js login` (or call the `login` tool).',
    );
  }
  if (!prune) return;

  const { pruneBuilds, megabytes, cacheRoot } = await import('./browser-cache.js');
  const { profileLockHolder } = await import('./profile-lock.js');
  const removed = pruneBuilds(profileLockHolder(PROFILE_DIR));
  if (removed.length === 0) {
    console.log(`\nNo unused browser builds in ${cacheRoot()}.`);
    return;
  }
  for (const b of removed) console.log(`Removed ${b.name} (${megabytes(b.bytes)})`);
  console.log(`Freed ${megabytes(removed.reduce((sum, b) => sum + b.bytes, 0))}.`);
}

async function run(cmd: string | undefined, args: string[]): Promise<void> {
  switch (cmd) {
    case undefined:
      // index.js starts the server on import, so configs that still point at
      // build/index.js directly keep working.
      await import('./index.js');
      return;
    case 'install':
      return install(args.includes('--prune'));
    case 'login':
      return (await import('./login.js')).login();
    case 'doctor': {
      const { runDoctor } = await import('./doctor.js');
      process.exitCode = await runDoctor({
        nodeRange: pkg.engines.node,
        checkLogin: args.includes('--login'),
      });
      return;
    }
    case 'help':
    case '-h':
    case '--help':
      console.log(HELP);
      return;
    case '-v':
    case '--version':
      console.log(pkg.version);
      return;
    default:
      console.error(`Unknown command: ${cmd}\n\n${HELP}`);
      process.exitCode = 2;
  }
}

const [cmd, ...args] = process.argv.slice(2);
run(cmd, args).catch((err: unknown) => {
  console.error(`vn-shopping-mcp ${cmd}: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
});
