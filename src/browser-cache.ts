/**
 * Apostate keeps each Chromium build it downloads under `<cacheDir>/<version>/`.
 * When upgrading `@heretic-tech/apostate`, older version folders remain on disk.
 * This lists cached builds and prunes the ones the installed Apostate version no longer uses.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CHROMIUM_VERSION } from '@heretic-tech/apostate';
import type { LockHolder } from './profile-lock.js';

export interface CachedBuild {
  name: string;
  bytes: number;
  /** The build the installed Apostate launches. */
  current: boolean;
  /** Safe to delete: another build is current. */
  stale: boolean;
}

/** Mirrors Apostate's defaultCacheDir(). */
export function cacheRoot(env: NodeJS.ProcessEnv = process.env): string {
  if (env.APOSTATE_CACHE_DIR) return env.APOSTATE_CACHE_DIR;
  if (process.platform === 'win32') {
    return path.join(env.LOCALAPPDATA || env.TEMP || os.homedir(), 'apostate', 'cache');
  }
  if (process.platform === 'darwin')
    return path.join(os.homedir(), 'Library', 'Caches', 'apostate');
  return path.join(env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'apostate');
}

/**
 * A finished build's folder. Matches Apostate version folders (`155.0.8059.31`)
 * as well as `chromium-<version>[-pro]` entries while ignoring `.extract-*` or partial folders.
 */
const BUILD = /^(?:chromium-)?\d+(\.\d+)+(-pro)?$/;

/**
 * Cache entries that are Chromium builds other than `currentDir`. With no
 * current build nothing counts as stale, so a prune can never leave the user
 * with no browser at all.
 */
export function staleBuilds(entries: string[], currentDir: string | null | undefined): string[] {
  if (!currentDir) return [];
  const current = path.basename(currentDir);
  return entries.filter((e) => BUILD.test(e) && e !== current);
}

function sizeOf(p: string): number {
  const st = fs.lstatSync(p);
  if (!st.isDirectory()) return st.size;
  return fs.readdirSync(p).reduce((sum, e) => sum + sizeOf(path.join(p, e)), 0);
}

export function listBuilds(): CachedBuild[] {
  const root = cacheRoot();
  if (!fs.existsSync(root)) return [];
  const currentVersionDir = path.join(root, CHROMIUM_VERSION);
  const currentDir = fs.existsSync(currentVersionDir) ? currentVersionDir : null;
  const entries = fs.readdirSync(root).filter((e) => BUILD.test(e));
  const stale = new Set(staleBuilds(entries, currentDir));
  return entries.map((name) => ({
    name,
    bytes: sizeOf(path.join(root, name)),
    current: !!currentDir && name === path.basename(currentDir),
    stale: stale.has(name),
  }));
}

/**
 * Delete every build except the current one. Returns what was removed.
 */
export function pruneBuilds(inUse: LockHolder | null): CachedBuild[] {
  if (inUse) {
    throw new Error(
      `a browser is running on the Shopee profile (pid ${inUse.pid}) and may be using one of these builds. ` +
        'Quit your MCP client, then run this again. Nothing was deleted.',
    );
  }
  const removed = listBuilds().filter((b) => b.stale);
  for (const b of removed)
    fs.rmSync(path.join(cacheRoot(), b.name), { recursive: true, force: true });
  return removed;
}

export function megabytes(bytes: number): string {
  return `${Math.round(bytes / 1024 / 1024)} MB`;
}
