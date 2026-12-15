import { chromium } from 'playwright-core';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { debug } from './session.js';
import { envMs } from '../utils/env.js';
import { ToolError } from '../utils/errors.js';

const ALLOWED_CDP_PROTOCOLS = new Set(['ws:', 'wss:', 'http:', 'https:']);

export const LIGHTPANDA_START_HINT =
  'Start Lightpanda with `lightpanda serve --host 127.0.0.1 --port 9222` ' +
  'or Docker `docker run -d --name lightpanda -p 9222:9222 lightpanda/browser:nightly`, ' +
  'then set LIGHTPANDA_CDP_URL=ws://127.0.0.1:9222.';

export function lightpandaTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  return envMs(env.LIGHTPANDA_TIMEOUT_MS, 20_000, 3_000);
}

/**
 * Returns the validated Lightpanda CDP URL if configured, or `undefined` when unset.
 * Accepts ws://, wss://, http://, or https:// endpoints.
 */
export function lightpandaCdpUrl(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const raw = env.LIGHTPANDA_CDP_URL?.trim();
  if (!raw) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new ToolError(
      `Invalid LIGHTPANDA_CDP_URL "${raw}". Expected a ws:// or http:// CDP endpoint (e.g. ws://127.0.0.1:9222).`,
    );
  }
  if (!ALLOWED_CDP_PROTOCOLS.has(parsed.protocol)) {
    throw new ToolError(
      `Unsupported LIGHTPANDA_CDP_URL protocol "${parsed.protocol}". Use ws://, wss://, http://, or https://.`,
    );
  }
  return raw;
}

export function isLightpandaConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(lightpandaCdpUrl(env));
}

export interface LightpandaFetchOptions {
  waitUntil?: 'load' | 'domcontentloaded' | 'networkidle';
  waitMs?: number;
  timeoutMs?: number;
  /** Optional window global property name to read safely (e.g. "pageData"). */
  windowVar?: string;
}

export interface LightpandaFetchResult {
  url: string;
  title: string;
  html: string;
  text: string;
  windowData?: unknown;
}

/**
 * Fetch and extract a page through a running Lightpanda CDP server.
 * Always closes the opened page/context and disconnects the CDP browser in `finally`.
 */
export async function fetchWithLightpanda(
  targetUrl: string,
  opts: LightpandaFetchOptions = {},
): Promise<LightpandaFetchResult> {
  const cdpUrl = lightpandaCdpUrl();
  if (!cdpUrl) {
    throw new ToolError(`LIGHTPANDA_CDP_URL is not configured. ${LIGHTPANDA_START_HINT}`);
  }

  let parsedTarget: URL;
  try {
    parsedTarget = new URL(targetUrl);
  } catch {
    throw new ToolError(`Invalid URL for Lightpanda fetch: "${targetUrl}".`);
  }
  if (!['http:', 'https:'].includes(parsedTarget.protocol)) {
    throw new ToolError(
      `Lightpanda only fetches http:// or https:// URLs (got ${parsedTarget.protocol}).`,
    );
  }

  const timeoutMs = opts.timeoutMs ?? lightpandaTimeoutMs();
  const waitUntil = opts.waitUntil ?? 'domcontentloaded';

  let browser: Browser | undefined;
  let context: BrowserContext | undefined;
  let ownsContext = false;
  let page: Page | undefined;

  try {
    debug(`Connecting to Lightpanda CDP at ${cdpUrl} (timeout=${timeoutMs}ms)`);
    browser = await chromium.connectOverCDP(cdpUrl, { timeout: timeoutMs });

    const existing = browser.contexts();
    if (existing.length > 0) {
      context = existing[0];
    } else {
      context = await browser.newContext();
      ownsContext = true;
    }

    page = await context.newPage();
    page.setDefaultTimeout(timeoutMs);

    await page.goto(parsedTarget.toString(), { waitUntil, timeout: timeoutMs });
    if (opts.waitMs && opts.waitMs > 0) {
      await page.waitForTimeout(Math.min(opts.waitMs, 15_000));
    }

    const extracted = await page.evaluate((varName?: string) => {
      const title = document.title || '';
      const html = document.documentElement?.outerHTML || '';
      const rawText = document.body?.innerText || document.body?.textContent || '';
      const text = rawText
        .replace(/\r\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
      let windowData: unknown = undefined;
      if (varName) {
        const win = window as unknown as Record<string, unknown>;
        windowData = win[varName];
      }
      return {
        url: window.location.href,
        title,
        html,
        text,
        windowData,
      };
    }, opts.windowVar);

    return {
      url: extracted.url || parsedTarget.toString(),
      title: extracted.title,
      html: extracted.html,
      text: extracted.text,
      ...(opts.windowVar !== undefined ? { windowData: extracted.windowData } : {}),
    };
  } catch (err) {
    if (err instanceof ToolError) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    throw new ToolError(
      `Lightpanda CDP request failed (${msg}). Verify Lightpanda is running at ${cdpUrl}. ${LIGHTPANDA_START_HINT}`,
    );
  } finally {
    if (page) await page.close().catch(() => {});
    if (ownsContext && context) await context.close().catch(() => {});
    if (browser) await browser.close().catch(() => {});
  }
}
