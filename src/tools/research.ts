import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { ShopeeAuthRequiredError, shopeeCapture, shopeeUrl } from '../api/client.js';
import type { SearchItemsResponse } from '../api/types.js';
import { fetchWithLightpanda } from '../browser/lightpanda.js';
import {
  computePriceStats,
  formatVnd,
  normalizeVietnamese,
  searchChotot,
} from '../platforms/chotot.js';
import type { PriceStats } from '../platforms/chotot.js';
import { searchLazadaVN } from '../platforms/lazada.js';
import { getTikTokProductVN, getTikTokProvider } from '../platforms/tiktok.js';
import { cached } from '../utils/cache.js';
import { truncate } from '../utils/format.js';
import { buildSearchPath, flattenSearchItems, resultData } from './search.js';
import { READ_ONLY, tool } from './shared.js';

export type ResearchPlatform = 'shopee' | 'chotot' | 'lazada' | 'tiktok';
export type PricePlatform = 'shopee' | 'chotot' | 'lazada';
export type ResearchSort = 'relevance' | 'price_asc' | 'price_desc' | 'rating';

export interface UnifiedListing {
  platform: ResearchPlatform;
  id: string;
  title: string;
  priceVnd: number | null;
  originalPriceVnd: number | null;
  rating: number | null;
  reviewCount: number | null;
  soldCount: number | null;
  soldText: string | null;
  shopName: string | null;
  isOfficial: boolean;
  location: string | null;
  condition: 'new' | 'used' | 'unknown';
  url: string;
}

export interface PlatformSearchStatus {
  platform: ResearchPlatform;
  status: 'ok' | 'degraded' | 'unconfigured';
  count: number;
  note?: string;
}

const ACCESSORY_KEYWORDS = [
  'op lung',
  'cuong luc',
  'kinh cuong luc',
  'dan man hinh',
  'mieng dan',
  'bao da',
  'op dien thoai',
  'day deo',
  'tui chong soc',
];

/**
 * Filter out listings below `minPrice` or obvious low-relevance accessories
 * (like screen protectors/cases when searching for the main product).
 */
export function filterAccessoryNoise(
  listings: UnifiedListing[],
  opts: { minPrice?: number; query?: string; dropAccessories?: boolean } = {},
): { kept: UnifiedListing[]; droppedCount: number } {
  const dropAcc = opts.dropAccessories ?? true;
  const normQuery = opts.query ? normalizeVietnamese(opts.query) : '';
  const queryMentionsAccessory = ACCESSORY_KEYWORDS.some((kw) => normQuery.includes(kw));

  const kept: UnifiedListing[] = [];
  for (const item of listings) {
    if (opts.minPrice !== undefined && item.priceVnd !== null && item.priceVnd < opts.minPrice) {
      continue;
    }
    if (dropAcc && !queryMentionsAccessory) {
      const normTitle = normalizeVietnamese(item.title);
      if (ACCESSORY_KEYWORDS.some((kw) => normTitle.includes(kw))) {
        continue;
      }
    }
    kept.push(item);
  }
  return { kept, droppedCount: listings.length - kept.length };
}

/**
 * Merge and rank listings across platforms.
 * For `relevance`, interleaves results round-robin across platforms so every platform surfaces near the top.
 */
export function mergeAndRankListings(
  listings: UnifiedListing[],
  sort: ResearchSort = 'relevance',
): UnifiedListing[] {
  if (sort === 'price_asc') {
    return listings.slice().sort((a, b) => {
      const pa = a.priceVnd ?? Number.POSITIVE_INFINITY;
      const pb = b.priceVnd ?? Number.POSITIVE_INFINITY;
      return pa - pb;
    });
  }
  if (sort === 'price_desc') {
    return listings.slice().sort((a, b) => {
      const pa = a.priceVnd ?? -1;
      const pb = b.priceVnd ?? -1;
      return pb - pa;
    });
  }
  if (sort === 'rating') {
    return listings.slice().sort((a, b) => {
      const ra = a.rating ?? -1;
      const rb = b.rating ?? -1;
      if (rb !== ra) return rb - ra;
      return (b.reviewCount ?? 0) - (a.reviewCount ?? 0);
    });
  }

  // Round-robin interleave per platform for balanced relevance view.
  const buckets = new Map<ResearchPlatform, UnifiedListing[]>();
  for (const item of listings) {
    const list = buckets.get(item.platform) ?? [];
    list.push(item);
    buckets.set(item.platform, list);
  }
  const queues = Array.from(buckets.values());
  const out: UnifiedListing[] = [];
  let idx = 0;
  let added = true;
  while (added) {
    added = false;
    for (const q of queues) {
      if (idx < q.length) {
        out.push(q[idx]);
        added = true;
      }
    }
    idx++;
  }
  return out;
}

const PLATFORM_LABEL: Record<ResearchPlatform, string> = {
  shopee: 'Shopee',
  lazada: 'Lazada',
  chotot: 'Chợ Tốt',
  tiktok: 'TikTok Shop',
};

export function formatMultiPlatformResults(
  query: string,
  listings: UnifiedListing[],
  statuses: PlatformSearchStatus[],
  warnings: string[] = [],
): string {
  const lines: string[] = [`🔎 **VN Multi-Platform Search** for "${query}"`, ''];

  lines.push('📡 **Platform Status:**');
  for (const s of statuses) {
    const icon = s.status === 'ok' ? '✅' : s.status === 'unconfigured' ? '⚙️' : '⚠️';
    const detail = s.note ? ` — ${s.note}` : '';
    lines.push(`  ${icon} **${PLATFORM_LABEL[s.platform]}**: ${s.count} items${detail}`);
  }

  if (warnings.length > 0) {
    lines.push('', ...warnings.map((w) => `⚠️ ${w}`));
  }

  lines.push('');
  if (listings.length === 0) {
    lines.push('No matching listings returned across the requested platforms.');
    return lines.join('\n');
  }

  listings.forEach((it, idx) => {
    const badgeParts: string[] = [`[${PLATFORM_LABEL[it.platform]}]`];
    if (it.isOfficial) badgeParts.push('[Mall]');
    if (it.condition === 'used') badgeParts.push('[Used]');

    const priceStr = it.priceVnd !== null ? formatVnd(it.priceVnd) : 'N/A';
    const origStr =
      it.originalPriceVnd !== null && it.priceVnd !== null && it.originalPriceVnd > it.priceVnd
        ? ` ~~${formatVnd(it.originalPriceVnd)}~~`
        : '';
    const ratingStr = it.rating !== null ? `⭐ ${it.rating.toFixed(1)}` : '⭐ N/A';
    const soldStr = it.soldText
      ? ` | 📦 ${it.soldText}`
      : it.soldCount !== null
        ? ` | 📦 ${it.soldCount} sold`
        : '';
    const shopStr = it.shopName ? ` | 🏪 ${it.shopName}` : '';
    const locStr = it.location ? ` | 📍 ${it.location}` : '';

    lines.push(
      `${idx + 1}. ${badgeParts.join(' ')} **${it.title}**`,
      `   💰 ${priceStr}${origStr} | ${ratingStr}${soldStr}${shopStr}${locStr}`,
      `   🔗 ${it.url}`,
    );
  });

  return lines.join('\n');
}

function parseSoldNumber(soldText: string | null): number | null {
  if (!soldText) return null;
  const m = soldText.toLowerCase().match(/(\d+(?:[.,]\d+)?)\s*([kmb]|tr|nghin|ngàn)?/);
  if (!m) return null;
  const num = Number(m[1].replace(',', '.'));
  if (!Number.isFinite(num)) return null;
  const unit = m[2];
  if (unit === 'k' || unit === 'nghin' || unit === 'ngàn') return Math.round(num * 1000);
  if (unit === 'm' || unit === 'tr') return Math.round(num * 1_000_000);
  return Math.round(num);
}

async function fetchShopeeUnified(
  query: string,
  sort: ResearchSort,
  limit: number,
  minPrice?: number,
  maxPrice?: number,
): Promise<{ items: UnifiedListing[]; note?: string }> {
  const shopeeSort =
    sort === 'price_asc' ? 'price_low' : sort === 'price_desc' ? 'price_high' : 'relevance';
  const searchUrl = shopeeUrl(buildSearchPath(query, 1, shopeeSort, { minPrice, maxPrice }));
  const data = await shopeeCapture<SearchItemsResponse>(searchUrl, 'search/search_items');
  const rawItems = flattenSearchItems(data.items).slice(0, limit);
  const items: UnifiedListing[] = rawItems.map((raw) => {
    const r = resultData(raw);
    return {
      platform: 'shopee',
      id: r.itemId,
      title: r.name,
      priceVnd: r.priceWithVoucher ?? r.price,
      originalPriceVnd: r.priceBeforeDiscount ?? (r.priceWithVoucher ? r.price : null),
      rating: r.rating,
      reviewCount: null,
      soldCount: parseSoldNumber(r.sold),
      soldText: r.sold,
      shopName: null,
      isOfficial: Boolean(raw.isOfficialShop),
      location: r.location,
      condition: 'unknown',
      url: r.url,
    };
  });
  return { items };
}

async function fetchChototUnified(
  query: string,
  sort: ResearchSort,
  limit: number,
  minPrice?: number,
  maxPrice?: number,
  region?: string,
): Promise<{ items: UnifiedListing[]; note?: string }> {
  const chototSort =
    sort === 'price_asc' ? 'price_asc' : sort === 'price_desc' ? 'price_desc' : 'newest';
  const res = await searchChotot({
    query,
    minPrice,
    maxPrice,
    region,
    sort: chototSort,
    matchAll: true,
    limit,
  });
  const items: UnifiedListing[] = res.ads.map((ad) => ({
    platform: 'chotot',
    id: ad.listId,
    title: ad.subject,
    priceVnd: ad.priceVnd,
    originalPriceVnd: null,
    rating: null,
    reviewCount: null,
    soldCount: null,
    soldText: null,
    shopName: ad.sellerName,
    isOfficial: ad.isShop,
    location: [ad.area, ad.region].filter(Boolean).join(', ') || null,
    condition: ad.condition?.toLowerCase().includes('mới') ? 'new' : 'used',
    url: ad.url,
  }));
  const note = res.mixedListingTypes
    ? 'contains mixed sale/rent ads (asking prices only)'
    : 'asking prices (used/classifieds)';
  return { items, note };
}

async function fetchLazadaUnified(
  query: string,
  sort: ResearchSort,
  limit: number,
  minPrice?: number,
  maxPrice?: number,
): Promise<{ items: UnifiedListing[]; note?: string }> {
  const lazadaSort =
    sort === 'price_asc' ? 'price_asc' : sort === 'price_desc' ? 'price_desc' : 'popularity';
  const res = await searchLazadaVN({
    query,
    page: 1,
    sort: lazadaSort,
    minPrice,
    maxPrice,
  });
  const items: UnifiedListing[] = res.items.slice(0, limit).map((it) => ({
    platform: 'lazada',
    id: it.itemId,
    title: it.name,
    priceVnd: it.priceVnd,
    originalPriceVnd: it.originalPriceVnd,
    rating: it.rating,
    reviewCount: it.reviewCount,
    soldCount: parseSoldNumber(it.soldText),
    soldText: it.soldText,
    shopName: it.sellerName,
    isOfficial: it.isLazMall,
    location: it.location,
    condition: 'new',
    url: it.url,
  }));
  return { items, note: `via ${res.via}` };
}

function summarizeError(err: unknown): string {
  if (err instanceof ShopeeAuthRequiredError) {
    return 'Not signed in to Shopee. Run `login` tool or `shopee-mcp login` to include Shopee VN.';
  }
  return err instanceof Error ? err.message : String(err);
}

function formatStatsBlock(label: string, stats: PriceStats): string[] {
  return [
    `**${label}** (sample=${stats.sampleSize}, outliers removed=${stats.outliersRemoved}):`,
    `  • Min: ${formatVnd(stats.min)} | P25: ${formatVnd(stats.p25)} | **Median: ${formatVnd(stats.median)}** | P75: ${formatVnd(stats.p75)} | Max: ${formatVnd(stats.max)}`,
  ];
}

function extractPriceHintsFromText(text: string, maxHints = 10): string[] {
  const matches = text.match(/\d{1,3}(?:[.,]\d{3})+(?:\s*(?:₫|đ|vnđ|vnd))?/gi) ?? [];
  const unique = new Set<string>();
  for (const m of matches) {
    const clean = m.trim();
    if (clean.length >= 5) unique.add(clean);
    if (unique.size >= maxHints) break;
  }
  return Array.from(unique);
}

export const vnSearchShape = {
  query: z.string(),
  statuses: z.array(
    z.object({
      platform: z.enum(['shopee', 'chotot', 'lazada', 'tiktok']),
      status: z.enum(['ok', 'degraded', 'unconfigured']),
      count: z.number(),
      note: z.string().optional(),
    }),
  ),
  results: z.array(
    z.object({
      platform: z.enum(['shopee', 'chotot', 'lazada', 'tiktok']),
      id: z.string(),
      title: z.string(),
      priceVnd: z.number().nullable(),
      originalPriceVnd: z.number().nullable(),
      rating: z.number().nullable(),
      soldText: z.string().nullable(),
      shopName: z.string().nullable(),
      isOfficial: z.boolean(),
      location: z.string().nullable(),
      condition: z.enum(['new', 'used', 'unknown']),
      url: z.string(),
    }),
  ),
};

export function registerResearchTools(server: McpServer): void {
  tool(
    server,
    'vn_search_all',
    {
      description:
        'Search across multiple Vietnam e-commerce platforms in parallel (Shopee VN, Lazada VN, Chợ Tốt, TikTok Shop) ' +
        'and normalize results into a unified schema. Uses partial degradation: if one platform is blocked or not logged in, ' +
        'results from all working platforms are still returned alongside clear per-platform status warnings.',
      inputSchema: {
        query: z.string().min(1).describe('Product search query, e.g. "tai nghe sony wh-1000xm5"'),
        platforms: z
          .array(z.enum(['shopee', 'chotot', 'lazada', 'tiktok']))
          .min(1)
          .default(['chotot', 'lazada', 'shopee'])
          .describe('Platforms to query (default: ["chotot", "lazada", "shopee"])'),
        minPrice: z
          .number()
          .min(0)
          .optional()
          .describe('Minimum price in VND (helps filter out cases/cables)'),
        maxPrice: z.number().min(0).optional().describe('Maximum price in VND'),
        chototRegion: z
          .string()
          .optional()
          .describe('Optional Chợ Tốt province/city filter (e.g. "hcm", "hn", "danang")'),
        sort: z
          .enum(['relevance', 'price_asc', 'price_desc', 'rating'])
          .default('relevance')
          .describe('How to merge and sort combined results (default: relevance)'),
        filterAccessories: z
          .boolean()
          .default(true)
          .describe(
            'Drop obvious cases/screen-protector noise unless the query asks for them (default: true)',
          ),
        limitPerPlatform: z
          .number()
          .int()
          .min(1)
          .max(15)
          .default(8)
          .describe('Max results per platform, 1-15 (default: 8)'),
      },
      outputSchema: vnSearchShape,
      annotations: READ_ONLY,
    },
    async ({
      query,
      platforms,
      minPrice,
      maxPrice,
      chototRegion,
      sort,
      filterAccessories,
      limitPerPlatform,
    }) => {
      const uniquePlatforms = Array.from(new Set(platforms));
      const statuses: PlatformSearchStatus[] = [];
      const collected: UnifiedListing[] = [];
      const warnings: string[] = [];

      const jobs = uniquePlatforms.map(async (platform) => {
        if (platform === 'shopee') {
          return {
            platform,
            ...(await fetchShopeeUnified(query, sort, limitPerPlatform, minPrice, maxPrice)),
          };
        }
        if (platform === 'chotot') {
          return {
            platform,
            ...(await fetchChototUnified(
              query,
              sort,
              limitPerPlatform,
              minPrice,
              maxPrice,
              chototRegion,
            )),
          };
        }
        if (platform === 'lazada') {
          return {
            platform,
            ...(await fetchLazadaUnified(query, sort, limitPerPlatform, minPrice, maxPrice)),
          };
        }
        // TikTok Shop keyword search is not publicly exposed on web without third-party search APIs.
        const provider = getTikTokProvider();
        return {
          platform,
          items: [] as UnifiedListing[],
          unconfigured: provider === 'unconfigured',
          note:
            provider === 'unconfigured'
              ? 'TikTok Shop VN search requires CHOCODE_API_KEY or APIFY_TOKEN; use `tiktok_get_product` for direct TikTok Shop links.'
              : 'TikTok Shop VN keyword search is unavailable here; pass a direct TikTok Shop product URL/ID to `tiktok_get_product`.',
        };
      });

      const settled = await Promise.allSettled(jobs);
      settled.forEach((res, i) => {
        const platform = uniquePlatforms[i];
        if (res.status === 'fulfilled') {
          const val = res.value;
          const isUnconfigured = 'unconfigured' in val && val.unconfigured;
          const isTikTokNotice = platform === 'tiktok' && val.items.length === 0;
          statuses.push({
            platform,
            status: isUnconfigured ? 'unconfigured' : isTikTokNotice ? 'degraded' : 'ok',
            count: val.items.length,
            ...(val.note ? { note: val.note } : {}),
          });
          collected.push(...val.items);
        } else {
          statuses.push({
            platform,
            status: 'degraded',
            count: 0,
            note: summarizeError(res.reason),
          });
        }
      });

      const { kept, droppedCount } = filterAccessoryNoise(collected, {
        minPrice,
        query,
        dropAccessories: filterAccessories,
      });
      if (droppedCount > 0) {
        warnings.push(`Filtered out ${droppedCount} low-price or accessory-noise items.`);
      }

      const ranked = mergeAndRankListings(kept, sort);
      return {
        text: formatMultiPlatformResults(query, ranked, statuses, warnings),
        data: {
          query,
          statuses,
          results: ranked.map((r) => ({
            platform: r.platform,
            id: r.id,
            title: r.title,
            priceVnd: r.priceVnd,
            originalPriceVnd: r.originalPriceVnd,
            rating: r.rating,
            soldText: r.soldText,
            shopName: r.shopName,
            isOfficial: r.isOfficial,
            location: r.location,
            condition: r.condition,
            url: r.url,
          })),
        },
      };
    },
  );

  tool(
    server,
    'vn_analyze_price',
    {
      description:
        'Benchmark a product price across Shopee VN, Lazada VN, and Chợ Tốt: calculates Min, P25, Median, P75, and Max ' +
        '(with IQR outlier removal) per platform and combined, plus optional deal evaluation for `targetPrice` in VND.',
      inputSchema: {
        query: z.string().min(1).describe('Product query to benchmark, e.g. "airpods pro 2"'),
        platforms: z
          .array(z.enum(['shopee', 'chotot', 'lazada']))
          .min(1)
          .default(['chotot', 'lazada', 'shopee'])
          .describe('Platforms to sample (default: ["chotot", "lazada", "shopee"])'),
        minPrice: z
          .number()
          .min(0)
          .optional()
          .describe('Price floor in VND to exclude unrelated accessories (strongly recommended)'),
        maxPrice: z.number().min(0).optional().describe('Price ceiling in VND'),
        chototRegion: z.string().optional().describe('Optional Chợ Tốt province/city filter'),
        filterAccessories: z
          .boolean()
          .default(true)
          .describe('Filter obvious accessory noise (default: true)'),
        targetPrice: z
          .number()
          .positive()
          .optional()
          .describe(
            'Optional candidate price in VND to evaluate (is this deal cheap, fair, or overpriced?)',
          ),
      },
      annotations: READ_ONLY,
    },
    async ({
      query,
      platforms,
      minPrice,
      maxPrice,
      chototRegion,
      filterAccessories,
      targetPrice,
    }) => {
      const uniquePlatforms = Array.from(new Set(platforms));
      const perPlatform = new Map<PricePlatform, UnifiedListing[]>();
      const platformErrors: string[] = [];

      const jobs = uniquePlatforms.map(async (p) => {
        if (p === 'shopee') {
          return { p, ...(await fetchShopeeUnified(query, 'relevance', 30, minPrice, maxPrice)) };
        }
        if (p === 'lazada') {
          return { p, ...(await fetchLazadaUnified(query, 'relevance', 30, minPrice, maxPrice)) };
        }
        return {
          p,
          ...(await fetchChototUnified(query, 'relevance', 40, minPrice, maxPrice, chototRegion)),
        };
      });

      const settled = await Promise.allSettled(jobs);
      settled.forEach((res, i) => {
        const p = uniquePlatforms[i];
        if (res.status === 'fulfilled') {
          const { kept } = filterAccessoryNoise(res.value.items, {
            minPrice,
            query,
            dropAccessories: filterAccessories,
          });
          perPlatform.set(p, kept);
        } else {
          platformErrors.push(`⚠️ ${PLATFORM_LABEL[p]}: ${summarizeError(res.reason)}`);
        }
      });

      const lines: string[] = [`📊 **VN Cross-Platform Price Benchmark** for "${query}"`, ''];
      if (platformErrors.length > 0) {
        lines.push(...platformErrors, '');
      }

      const allPrices: number[] = [];
      for (const p of uniquePlatforms) {
        const items = perPlatform.get(p) ?? [];
        const prices = items.map((x) => x.priceVnd).filter((v): v is number => v !== null && v > 0);
        allPrices.push(...prices);
        const stats = computePriceStats(prices);
        if (stats) {
          lines.push(...formatStatsBlock(PLATFORM_LABEL[p], stats));
        } else if (perPlatform.has(p)) {
          lines.push(`**${PLATFORM_LABEL[p]}**: Not enough priced listings.`);
        }
      }

      const combined = computePriceStats(allPrices, targetPrice);
      lines.push('');
      if (combined) {
        lines.push(...formatStatsBlock('Combined Market (all working platforms)', combined));
        if (combined.priceCheck) {
          lines.push(
            '',
            `🎯 **Deal Evaluation for ${formatVnd(combined.priceCheck.targetPrice)}:** ${combined.priceCheck.summary}`,
          );
        }
      } else {
        lines.push('Not enough priced listings across platforms to compute a combined benchmark.');
      }
      lines.push(
        '',
        'ℹ️ *Note: Shopee/Lazada show retail listing prices (often new), while Chợ Tốt shows second-hand asking prices.*',
      );
      return lines.join('\n');
    },
  );

  tool(
    server,
    'tiktok_get_product',
    {
      description:
        'Fetch product details from TikTok Shop Vietnam by product ID or URL. Uses CHOCODE_API_KEY, APIFY_TOKEN, ' +
        'or experimental LIGHTPANDA_CDP_URL if configured, and reports clearly when blocked or unconfigured.',
      inputSchema: {
        product: z
          .string()
          .min(1)
          .describe('TikTok Shop 15-22 digit product ID or tiktok.com/shop URL'),
      },
      annotations: READ_ONLY,
    },
    async ({ product }) => {
      const res = await getTikTokProductVN(product);
      const lines: string[] = [
        `🎵 **TikTok Shop VN** *(provider: ${res.provider}, status: ${res.status})*`,
      ];
      if (res.warning) lines.push(`⚠️ ${res.warning}`);
      if (res.status === 'ok') {
        lines.push(
          '',
          res.title ? `📦 **${res.title}**` : '📦 *(Title unavailable)*',
          `💰 **Price:** ${res.priceVnd !== null ? formatVnd(res.priceVnd) : 'Hidden on web / N/A'}` +
            (res.originalPriceVnd !== null &&
            res.priceVnd !== null &&
            res.originalPriceVnd > res.priceVnd
              ? ` ~~${formatVnd(res.originalPriceVnd)}~~`
              : '') +
            (res.discountPercent !== null ? ` (-${res.discountPercent}%)` : ''),
          res.rating !== null
            ? `⭐ **Rating:** ${res.rating.toFixed(1)}${res.reviewCount !== null ? ` (${res.reviewCount} reviews)` : ''}`
            : '',
          res.soldCount !== null ? `✅ **Sold:** ${res.soldCount.toLocaleString('vi-VN')}` : '',
          res.sellerName ? `🏪 **Seller:** ${res.sellerName}` : '',
          res.productId ? `🆔 Product ID: \`${res.productId}\`` : '',
        );
      }
      lines.push(`🔗 ${res.url}`);
      return lines.filter(Boolean).join('\n');
    },
  );

  tool(
    server,
    'web_extract_lightpanda',
    {
      description:
        'Extract clean text, title, and VND price hints from any JS-rendered Vietnam retail or review webpage ' +
        '(e.g. CellphoneS, Thế Giới Di Động, FPT Shop, Tinh Tế, Websosanh) via Lightpanda CDP (`LIGHTPANDA_CDP_URL`). ' +
        'Note: Do NOT use Lightpanda for Shopee (Shopee blocks headless engines; use `search_products` / `get_product_detail`).',
      inputSchema: {
        url: z.string().url().describe('Full http(s) URL of the retail or review page to inspect'),
        waitUntil: z
          .enum(['domcontentloaded', 'load', 'networkidle'])
          .default('domcontentloaded')
          .describe('Navigation wait condition (default: domcontentloaded)'),
        waitMs: z
          .number()
          .int()
          .min(0)
          .max(10_000)
          .default(1000)
          .describe('Extra milliseconds to wait for client-side hydration (default: 1000)'),
        maxChars: z
          .number()
          .int()
          .min(500)
          .max(25_000)
          .default(8000)
          .describe('Maximum text characters to return (default: 8000)'),
      },
      annotations: READ_ONLY,
    },
    async ({ url, waitUntil, waitMs, maxChars }) =>
      cached(['lightpanda-web', url, waitUntil, waitMs, maxChars], async () => {
        const res = await fetchWithLightpanda(url, { waitUntil, waitMs });
        const hints = extractPriceHintsFromText(res.text);
        const lines: string[] = [
          `🐼 **Lightpanda Web Extract**`,
          `📄 **Title:** ${res.title || '(no title)'}`,
          `🔗 **URL:** ${res.url}`,
        ];
        if (hints.length > 0) {
          lines.push(`💰 **Detected VND price hints:** ${hints.join(' | ')}`);
        }
        lines.push('', '📝 **Page Text:**', truncate(res.text || '(empty body text)', maxChars));
        return lines.join('\n');
      }),
  );
}
