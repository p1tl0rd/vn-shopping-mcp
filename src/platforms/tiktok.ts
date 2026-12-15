import { fetchWithLightpanda, isLightpandaConfigured } from '../browser/lightpanda.js';
import { cached } from '../utils/cache.js';
import { ToolError } from '../utils/errors.js';

const DEFAULT_TIMEOUT_MS = 25_000;
const TIKTOK_CACHE_TTL_MS = 60_000;
const DEFAULT_APIFY_ACTOR = 'jungle_synthesizer~tiktok-shop-product-detail-scraper';

export type TikTokProvider = 'chocode' | 'apify' | 'lightpanda' | 'unconfigured';

export interface TikTokProductRef {
  productId?: string;
  url: string;
}

export interface TikTokProductResult {
  status: 'ok' | 'blocked' | 'unconfigured';
  provider: TikTokProvider;
  productId: string | null;
  title: string | null;
  priceVnd: number | null;
  originalPriceVnd: number | null;
  discountPercent: number | null;
  soldCount: number | null;
  rating: number | null;
  reviewCount: number | null;
  sellerName: string | null;
  url: string;
  warning?: string;
}

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function asStr(v: unknown): string | null {
  if (typeof v === 'string') {
    const t = v.trim();
    return t ? t : null;
  }
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return null;
}

function asNum(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim()) {
    const cleaned = v.replace(/[^\d.-]/g, '');
    if (!cleaned) return null;
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/**
 * Parse a TikTok Shop product reference (15-22 digit product ID or shop.tiktok.com / tiktok.com URL).
 */
export function parseTikTokProductRef(input: string): TikTokProductRef | null {
  const trimmed = input.trim();
  if (/^\d{15,22}$/.test(trimmed)) {
    return {
      productId: trimmed,
      url: `https://shop.tiktok.com/vn/pdp/${trimmed}`,
    };
  }
  try {
    const u = new URL(trimmed);
    const host = u.hostname.toLowerCase();
    if (!host.endsWith('tiktok.com') && !host.endsWith('tiktokshop.com')) return null;
    const m = u.pathname.match(/(\d{15,22})/);
    return {
      ...(m ? { productId: m[1] } : {}),
      url: u.toString(),
    };
  } catch {
    return null;
  }
}

/**
 * Detect TikTok's Security Check / slider captcha gate in HTML or extracted text.
 */
export function isTikTokSecurityCheck(htmlOrText: string): boolean {
  const lower = htmlOrText.toLowerCase();
  return (
    lower.includes('security check') ||
    lower.includes('verifycenter') ||
    lower.includes('captcha_verify') ||
    lower.includes('tt_captcha') ||
    lower.includes('x-vc-captcha') ||
    lower.includes('slide to complete the puzzle') ||
    lower.includes('verify to continue')
  );
}

export function getTikTokProvider(env: NodeJS.ProcessEnv = process.env): TikTokProvider {
  if (env.CHOCODE_API_KEY?.trim()) return 'chocode';
  if (env.APIFY_TOKEN?.trim()) return 'apify';
  if (isLightpandaConfigured(env)) return 'lightpanda';
  return 'unconfigured';
}

function extractVndPriceHint(text: string): number | null {
  const matches = Array.from(text.matchAll(/(\d{1,3}(?:[.,]\d{3})+|\d{5,9})\s*(?:₫|đ|vnd)/gi));
  for (const m of matches) {
    const digits = m[1].replace(/[.,]/g, '');
    const n = Number(digits);
    if (Number.isFinite(n) && n >= 1000) return n;
  }
  return null;
}

async function fetchViaChoCode(
  ref: TikTokProductRef,
  apiKey: string,
): Promise<TikTokProductResult> {
  const baseUrl = (
    process.env.CHOCODE_TIKTOK_BASE_URL || 'https://tiktok-app.chocode.com.vn'
  ).replace(/\/$/, '');
  const qs = new URLSearchParams();
  if (ref.productId) qs.set('product_id', ref.productId);
  qs.set('url', ref.url);
  qs.set('region', 'VN');

  const res = await fetch(`${baseUrl}/v1/tiktok/get_product_detail?${qs.toString()}`, {
    headers: {
      accept: 'application/json',
      'X-API-Key': apiKey,
    },
    signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new ToolError(`ChoCode TikTok API returned HTTP ${res.status} (${res.statusText}).`);
  }
  const raw = asRecord(await res.json());
  const data = asRecord(raw.data ?? raw.product ?? raw);
  const shop = asRecord(data.shop ?? data.seller);
  return {
    status: 'ok',
    provider: 'chocode',
    productId: asStr(data.product_id ?? data.id) ?? ref.productId ?? null,
    title: asStr(data.title ?? data.name),
    priceVnd: asNum(data.price_vnd ?? data.price),
    originalPriceVnd: asNum(data.original_price ?? data.market_price),
    discountPercent: asNum(data.discount_percent),
    soldCount: asNum(data.sold_count ?? data.sold),
    rating: asNum(data.rating ?? data.rating_star),
    reviewCount: asNum(data.review_count),
    sellerName: asStr(shop.name ?? data.seller_name),
    url: asStr(data.url ?? data.link) ?? ref.url,
  };
}

async function fetchViaApify(ref: TikTokProductRef, token: string): Promise<TikTokProductResult> {
  const actorId = process.env.APIFY_TIKTOK_ACTOR_ID?.trim() || DEFAULT_APIFY_ACTOR;
  const endpoint = `https://api.apify.com/v2/acts/${encodeURIComponent(actorId)}/run-sync-get-dataset-items?token=${encodeURIComponent(token)}`;
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      productUrls: [ref.url],
      productIds: ref.productId ? [ref.productId] : undefined,
      country: 'VN',
      maxItems: 1,
    }),
    signal: AbortSignal.timeout(45_000),
  });
  if (!res.ok) {
    throw new ToolError(`Apify TikTok actor returned HTTP ${res.status} (${res.statusText}).`);
  }
  const arr = (await res.json()) as unknown;
  const first = Array.isArray(arr) && arr.length > 0 ? asRecord(arr[0]) : {};
  const shop = asRecord(first.shop);
  return {
    status: 'ok',
    provider: 'apify',
    productId: asStr(first.id ?? first.product_id) ?? ref.productId ?? null,
    title: asStr(first.title ?? first.name),
    priceVnd: asNum(first.price),
    originalPriceVnd: asNum(first.original_price),
    discountPercent: asNum(first.discount_percent),
    soldCount: asNum(first.sold_count),
    rating: asNum(first.rating),
    reviewCount: asNum(first.review_count),
    sellerName: asStr(shop.name ?? first.seller_name),
    url: asStr(first.link ?? first.url) ?? ref.url,
    ...(!asNum(first.price)
      ? {
          warning:
            'TikTok Shop VN web storefront may hide exact prices for some listings; check in the TikTok mobile app.',
        }
      : {}),
  };
}

async function fetchViaLightpanda(ref: TikTokProductRef): Promise<TikTokProductResult> {
  const page = await fetchWithLightpanda(ref.url, {
    waitUntil: 'domcontentloaded',
    waitMs: 2000,
  });
  if (isTikTokSecurityCheck(`${page.title}\n${page.text}\n${page.html}`)) {
    return {
      status: 'blocked',
      provider: 'lightpanda',
      productId: ref.productId ?? null,
      title: page.title || null,
      priceVnd: null,
      originalPriceVnd: null,
      discountPercent: null,
      soldCount: null,
      rating: null,
      reviewCount: null,
      sellerName: null,
      url: page.url || ref.url,
      warning:
        'TikTok Shop returned a Security Check / captcha gate to Lightpanda headless browser. ' +
        'For reliable TikTok Shop VN data, configure CHOCODE_API_KEY or APIFY_TOKEN.',
    };
  }

  return {
    status: 'ok',
    provider: 'lightpanda',
    productId: ref.productId ?? null,
    title: page.title || null,
    priceVnd: extractVndPriceHint(page.text),
    originalPriceVnd: null,
    discountPercent: null,
    soldCount: null,
    rating: null,
    reviewCount: null,
    sellerName: null,
    url: page.url || ref.url,
    warning:
      'Experimental Lightpanda scrape on TikTok Shop web; TikTok VN web storefront omits some fields available only in the mobile app.',
  };
}

export async function getTikTokProductVN(refInput: string): Promise<TikTokProductResult> {
  const ref = parseTikTokProductRef(refInput);
  if (!ref) {
    throw new ToolError(
      'Invalid TikTok Shop reference. Pass a 15-22 digit product ID or a tiktok.com/shop URL.',
    );
  }

  const provider = getTikTokProvider();
  if (provider === 'unconfigured') {
    return {
      status: 'unconfigured',
      provider: 'unconfigured',
      productId: ref.productId ?? null,
      title: null,
      priceVnd: null,
      originalPriceVnd: null,
      discountPercent: null,
      soldCount: null,
      rating: null,
      reviewCount: null,
      sellerName: null,
      url: ref.url,
      warning:
        'TikTok Shop VN is not configured. Set CHOCODE_API_KEY (chocode.com.vn), APIFY_TOKEN, or LIGHTPANDA_CDP_URL (experimental) in your MCP env.',
    };
  }

  return cached(
    ['tiktok-product', provider, ref.productId ?? ref.url],
    async () => {
      if (provider === 'chocode') return fetchViaChoCode(ref, process.env.CHOCODE_API_KEY!.trim());
      if (provider === 'apify') return fetchViaApify(ref, process.env.APIFY_TOKEN!.trim());
      return fetchViaLightpanda(ref);
    },
    TIKTOK_CACHE_TTL_MS,
  );
}
