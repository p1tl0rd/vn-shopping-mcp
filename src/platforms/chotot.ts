import { cached } from '../utils/cache.js';
import { ToolError } from '../utils/errors.js';

const CHOTOT_GATEWAY = 'https://gateway.chotot.com/v1/public';
const CHOTOT_CACHE_TTL_MS = 60_000;
const DEFAULT_TIMEOUT_MS = 15_000;

export const CHOTOT_REGIONS: Record<string, string> = {
  hcm: '13000',
  'tp hcm': '13000',
  tphcm: '13000',
  'ho chi minh': '13000',
  saigon: '13000',
  hn: '12000',
  hanoi: '12000',
  'ha noi': '12000',
  danang: '3017',
  'da nang': '3017',
  binhduong: '2011',
  'binh duong': '2011',
  dongnai: '2022',
  'dong nai': '2022',
  haiphong: '4027',
  'hai phong': '4027',
  cantho: '5027',
  'can tho': '5027',
};

export const CHOTOT_CATEGORIES: Record<string, string> = {
  phone: '5010',
  'dien thoai': '5010',
  laptop: '5030',
  tablet: '5040',
  'may tinh bang': '5040',
  desktop: '5070',
  pc: '5070',
  camera: '5050',
  'may anh': '5050',
  electronics: '5000',
  'do dien tu': '5000',
  motorbike: '2020',
  'xe may': '2020',
  car: '2010',
  'o to': '2010',
  property: '1000',
  'bat dong san': '1000',
  furniture: '14000',
  'noi that': '14000',
  fashion: '9000',
  'thoi trang': '9000',
};

export type ChototListingType = 'sale' | 'rent' | 'wanted_buy' | 'wanted_rent';
export type ChototSort = 'newest' | 'price_asc' | 'price_desc';

const LISTING_TYPE_TO_ST: Record<ChototListingType, string> = {
  sale: 's',
  rent: 'u',
  wanted_buy: 'k',
  wanted_rent: 'h',
};

export interface ChototAdSummary {
  listId: string;
  subject: string;
  priceVnd: number | null;
  priceString: string | null;
  condition: string | null;
  region: string | null;
  area: string | null;
  categoryName: string | null;
  listingType: string | null;
  sellerName: string | null;
  accountId: string | null;
  isShop: boolean;
  date: string | null;
  url: string;
  thumbnail: string | null;
  body: string | null;
}

export interface ChototAdDetail extends ChototAdSummary {
  images: string[];
  params: Array<{ label: string; value: string }>;
  sellerPhoneHidden: boolean;
  ratingAvg: number | null;
  ratingCount: number | null;
}

export interface ChototSearchParams {
  query: string;
  category?: string;
  region?: string;
  area?: string;
  minPrice?: number;
  maxPrice?: number;
  listingType?: ChototListingType;
  accountId?: string;
  limit?: number;
  offset?: number;
}

export interface ChototSearchResult {
  total: number;
  totalSaturated: boolean;
  fetchedCount: number;
  filteredOutUnmatched: number;
  mixedListingTypes: boolean;
  warnings: string[];
  ads: ChototAdSummary[];
}

export interface PriceCheckVerdict {
  targetPrice: number;
  belowPercent: number;
  abovePercent: number;
  position: 'below_typical' | 'within_typical' | 'above_typical';
  summary: string;
}

export interface PriceStats {
  rawCount: number;
  sampleSize: number;
  outliersRemoved: number;
  min: number;
  p25: number;
  median: number;
  p75: number;
  max: number;
  mean: number;
  priceCheck?: PriceCheckVerdict;
}

/** Normalize Vietnamese text by stripping accents and converting đ/Đ -> d. */
export function normalizeVietnamese(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Check whether `text` contains every alphanumeric token in `query` (accent-insensitive,
 * word-boundary aware). Also indexes letter/digit boundary sub-tokens (e.g. "iPhone13" ->
 * "iphone", "13") without matching arbitrary substrings like "3d" inside "M203dn" or "in"
 * inside "pin"/"chinh".
 * Used because Chợ Tốt's gateway UNIONs multi-word queries instead of intersecting them.
 */
export function matchesAllTokens(query: string, text: string): boolean {
  const normQuery = normalizeVietnamese(query);
  const tokens = normQuery
    .split(/[^a-z0-9]+/)
    .map((t) => t.trim())
    .filter(Boolean);
  if (tokens.length === 0) return true;

  const normText = normalizeVietnamese(text);
  const words = new Set<string>();
  for (const word of normText.split(/[^a-z0-9]+/)) {
    if (!word) continue;
    words.add(word);
    const parts = word.match(/[a-z]+|\d+/g);
    if (parts && parts.length > 1) {
      for (const part of parts) {
        words.add(part);
      }
    }
  }
  return tokens.every((tok) => words.has(tok));
}

export function resolveChototRegion(input?: string): string | undefined {
  if (!input?.trim()) return undefined;
  const trimmed = input.trim();
  if (/^\d+$/.test(trimmed)) return trimmed;
  const norm = normalizeVietnamese(trimmed);
  return CHOTOT_REGIONS[norm];
}

export function resolveChototCategory(input?: string): string | undefined {
  if (!input?.trim()) return undefined;
  const trimmed = input.trim();
  if (/^\d+$/.test(trimmed)) return trimmed;
  const norm = normalizeVietnamese(trimmed);
  return CHOTOT_CATEGORIES[norm];
}

/**
 * Build a Chợ Tốt `/ad-listing` URL using only verified working gateway query parameters.
 */
export function buildChototSearchUrl(params: ChototSearchParams): string {
  const qs = new URLSearchParams();
  if (params.query.trim()) qs.set('q', params.query.trim());

  const cg = resolveChototCategory(params.category);
  if (params.category && !cg) {
    throw new ToolError(
      `Unknown Chợ Tốt category "${params.category}". Pass a numeric code (e.g. 5010) or one of: ${Object.keys(CHOTOT_CATEGORIES).join(', ')}.`,
    );
  }
  if (cg) qs.set('cg', cg);

  const regionCode = resolveChototRegion(params.region);
  if (params.region && !regionCode) {
    throw new ToolError(
      `Unknown Chợ Tốt region "${params.region}". Pass a numeric region_v2 code (e.g. 13000) or one of: hcm, hn, danang, binhduong, dongnai, haiphong, cantho.`,
    );
  }
  if (regionCode) qs.set('region_v2', regionCode);

  if (params.area?.trim() && /^\d+$/.test(params.area.trim())) {
    qs.set('area_v2', params.area.trim());
  }

  if (params.minPrice !== undefined || params.maxPrice !== undefined) {
    const min = params.minPrice !== undefined ? Math.max(0, Math.floor(params.minPrice)) : 0;
    const max =
      params.maxPrice !== undefined && params.maxPrice >= min
        ? String(Math.floor(params.maxPrice))
        : '';
    qs.set('price', `${min}-${max}`);
  }

  if (params.listingType) {
    qs.set('st', LISTING_TYPE_TO_ST[params.listingType]);
  }

  if (params.accountId?.trim() && /^\d+$/.test(params.accountId.trim())) {
    qs.set('account_id', params.accountId.trim());
  }

  const limit = Math.max(1, Math.min(50, Math.floor(params.limit ?? 20)));
  qs.set('limit', String(limit));
  qs.set('o', String(Math.max(0, Math.floor(params.offset ?? 0))));

  return `${CHOTOT_GATEWAY}/ad-listing?${qs.toString()}`;
}

export function parseChototListingId(idOrUrl: string): string | null {
  const trimmed = idOrUrl.trim();
  if (/^\d{5,15}$/.test(trimmed)) return trimmed;
  try {
    const u = new URL(trimmed);
    if (!u.hostname.endsWith('chotot.com') && !u.hostname.endsWith('nhatot.com')) return null;
    const m = u.pathname.match(/(\d{5,15})\.htm/i) ?? u.pathname.match(/\/(\d{5,15})(?:\/|$)/);
    return m ? m[1] : null;
  } catch {
    const m = trimmed.match(/(\d{5,15})\.htm/i);
    return m ? m[1] : null;
  }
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
    const n = Number(v.trim());
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

export function parseChototAd(raw: unknown): ChototAdSummary | null {
  const r = asRecord(raw);
  const listId = asStr(r.list_id) ?? asStr(r.ad_id);
  const subject = asStr(r.subject);
  if (!listId || !subject) return null;

  const rawPrice = asNum(r.price);
  const priceVnd = rawPrice !== null && rawPrice >= 0 ? rawPrice : null;

  return {
    listId,
    subject,
    priceVnd,
    priceString: asStr(r.price_string),
    condition: asStr(r.condition_ad_name) ?? asStr(r.elt_condition_name),
    region: asStr(r.region_name),
    area: asStr(r.area_name) ?? asStr(r.ward_name),
    categoryName: asStr(r.category_name),
    listingType: asStr(r.type),
    sellerName: asStr(r.account_name),
    accountId: asStr(r.account_id),
    isShop: Boolean(r.company_ad),
    date: asStr(r.date),
    url: `https://www.chotot.com/${listId}.htm`,
    thumbnail: asStr(r.image),
    body: asStr(r.body),
  };
}

function quantile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0];
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  const weight = idx - lo;
  return sorted[lo] * (1 - weight) + sorted[hi] * weight;
}

/**
 * Compute price distribution statistics with Tukey IQR outlier filtering (when n >= 4).
 */
export function computePriceStats(prices: number[], priceCheck?: number): PriceStats | null {
  const valid = prices
    .filter((p) => Number.isFinite(p) && p > 0)
    .slice()
    .sort((a, b) => a - b);
  if (valid.length === 0) return null;

  let trimmed = valid;
  let outliersRemoved = 0;

  if (valid.length >= 4) {
    const q1 = quantile(valid, 0.25);
    const q3 = quantile(valid, 0.75);
    const iqr = q3 - q1;
    const lo = q1 - 1.5 * iqr;
    const hi = q3 + 1.5 * iqr;
    const kept = valid.filter((p) => p >= lo && p <= hi);
    if (kept.length > 0) {
      outliersRemoved = valid.length - kept.length;
      trimmed = kept;
    }
  }

  const min = trimmed[0];
  const max = trimmed[trimmed.length - 1];
  const p25 = Math.round(quantile(trimmed, 0.25));
  const median = Math.round(quantile(trimmed, 0.5));
  const p75 = Math.round(quantile(trimmed, 0.75));
  const mean = Math.round(trimmed.reduce((sum, v) => sum + v, 0) / trimmed.length);

  const stats: PriceStats = {
    rawCount: valid.length,
    sampleSize: trimmed.length,
    outliersRemoved,
    min,
    p25,
    median,
    p75,
    max,
    mean,
  };

  if (priceCheck !== undefined && Number.isFinite(priceCheck) && priceCheck > 0) {
    const belowCount = trimmed.filter((p) => p < priceCheck).length;
    const belowPercent = Math.round((belowCount / trimmed.length) * 100);
    const abovePercent = 100 - belowPercent;
    const position: PriceCheckVerdict['position'] =
      priceCheck < p25 ? 'below_typical' : priceCheck > p75 ? 'above_typical' : 'within_typical';
    const label =
      position === 'below_typical'
        ? 'Below typical asking range (P25–P75) — check condition/scam carefully.'
        : position === 'above_typical'
          ? 'Above typical asking range (P25–P75) — likely overpriced.'
          : 'Within typical asking range (P25–P75).';
    stats.priceCheck = {
      targetPrice: priceCheck,
      belowPercent,
      abovePercent,
      position,
      summary: `${label} ${belowPercent}% ask less, ${abovePercent}% ask this or more.`,
    };
  }

  return stats;
}

async function fetchChototJson(url: string): Promise<Record<string, unknown>> {
  let res: Response;
  try {
    res = await fetch(url, {
      headers: {
        accept: 'application/json',
        'user-agent':
          'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      },
      signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new ToolError(`Chợ Tốt API request failed: ${msg}`);
  }
  if (!res.ok) {
    throw new ToolError(`Chợ Tốt API returned HTTP ${res.status} (${res.statusText}).`);
  }
  const json = (await res.json()) as unknown;
  return asRecord(json);
}

export function sortChototAds(ads: ChototAdSummary[], sort: ChototSort): ChototAdSummary[] {
  if (sort === 'newest') return ads;
  return ads.slice().sort((a, b) => {
    const pa = a.priceVnd ?? Number.POSITIVE_INFINITY;
    const pb = b.priceVnd ?? Number.POSITIVE_INFINITY;
    if (sort === 'price_asc') return pa - pb;
    const da = a.priceVnd ?? -1;
    const db = b.priceVnd ?? -1;
    return db - da;
  });
}

export interface SearchChototOptions extends ChototSearchParams {
  matchAll?: boolean;
  sort?: ChototSort;
}

export async function searchChotot(opts: SearchChototOptions): Promise<ChototSearchResult> {
  const limit = Math.max(1, Math.min(50, Math.floor(opts.limit ?? 15)));
  const matchAll = opts.matchAll ?? true;
  const sort = opts.sort ?? 'newest';

  return cached(
    [
      'chotot-search',
      opts.query,
      opts.category ?? '',
      opts.region ?? '',
      opts.area ?? '',
      opts.minPrice ?? '',
      opts.maxPrice ?? '',
      opts.listingType ?? '',
      matchAll,
      sort,
      limit,
      opts.offset ?? 0,
    ],
    async () => {
      // Fetch up to 50 when matchAll or client-side sorting is active to survive OR-matching dilution.
      const fetchLimit = matchAll || sort !== 'newest' ? 50 : limit;
      const url = buildChototSearchUrl({ ...opts, limit: fetchLimit });
      const payload = await fetchChototJson(url);

      const rawAds = Array.isArray(payload.ads) ? payload.ads : [];
      const parsed = rawAds.map(parseChototAd).filter((a): a is ChototAdSummary => a !== null);

      const types = new Set(parsed.map((a) => a.listingType).filter(Boolean));
      const mixedListingTypes = types.has('s') && types.has('u');

      let filtered = parsed;
      let filteredOutUnmatched = 0;
      if (matchAll && opts.query.trim()) {
        filtered = parsed.filter((ad) =>
          matchesAllTokens(opts.query, `${ad.subject} ${ad.body ?? ''}`),
        );
        filteredOutUnmatched = parsed.length - filtered.length;
      }

      const sorted = sortChototAds(filtered, sort).slice(0, limit);
      const total = asNum(payload.total) ?? parsed.length;
      const totalSaturated = total >= 10_000;

      const warnings: string[] = [
        'Chợ Tốt prices are seller asking prices, not completed transaction prices.',
      ];
      if (mixedListingTypes && !opts.listingType) {
        warnings.push(
          'Results mix sale ("s") and rental ("u") listings. Pass listingType="sale" or "rent" before trusting price comparisons.',
        );
      }
      if (filteredOutUnmatched > 0) {
        warnings.push(
          `Filtered out ${filteredOutUnmatched}/${parsed.length} unrelated listings caused by Chợ Tốt keyword-OR matching.`,
        );
      }

      return {
        total,
        totalSaturated,
        fetchedCount: parsed.length,
        filteredOutUnmatched,
        mixedListingTypes,
        warnings,
        ads: sorted,
      };
    },
    CHOTOT_CACHE_TTL_MS,
  );
}

export async function getChototListing(idOrUrl: string): Promise<ChototAdDetail> {
  const listId = parseChototListingId(idOrUrl);
  if (!listId) {
    throw new ToolError(
      'Invalid Chợ Tốt listing reference. Pass a numeric listId or a chotot.com listing URL.',
    );
  }

  return cached(
    ['chotot-detail', listId],
    async () => {
      const payload = await fetchChototJson(`${CHOTOT_GATEWAY}/ad-listing/${listId}`);
      const adObj = payload.ad ? asRecord(payload.ad) : payload;
      const summary = parseChototAd(adObj);
      if (!summary) {
        throw new ToolError(`Chợ Tốt listing ${listId} was not found or has expired.`);
      }

      const imagesRaw = Array.isArray(adObj.images) ? adObj.images : [];
      const images = imagesRaw.map((img) => asStr(img)).filter((u): u is string => u !== null);

      const paramSources = [
        ...(Array.isArray(payload.parameters) ? payload.parameters : []),
        ...(Array.isArray(payload.ad_params) ? payload.ad_params : []),
      ];
      const params: Array<{ label: string; value: string }> = [];
      const seen = new Set<string>();
      for (const item of paramSources) {
        const rec = asRecord(item);
        const label = asStr(rec.label) ?? asStr(rec.name);
        const value = asStr(rec.value);
        if (label && value && !seen.has(label)) {
          seen.add(label);
          params.push({ label, value });
        }
      }

      const sellerInfo = asRecord(payload.seller_info);
      return {
        ...summary,
        images,
        params,
        sellerPhoneHidden: Boolean(adObj.phone_hidden ?? true),
        ratingAvg: asNum(sellerInfo.average_rating),
        ratingCount: asNum(sellerInfo.total_rating),
      };
    },
    CHOTOT_CACHE_TTL_MS,
  );
}

export interface AnalyzeChototOptions {
  query: string;
  category?: string;
  region?: string;
  minPrice?: number;
  maxPrice?: number;
  listingType?: ChototListingType;
  matchAll?: boolean;
  priceCheck?: number;
}

export async function analyzeChototPrices(opts: AnalyzeChototOptions): Promise<{
  stats: PriceStats | null;
  fetchedCount: number;
  matchedCount: number;
  mixedListingTypes: boolean;
  warnings: string[];
}> {
  const matchAll = opts.matchAll ?? true;
  return cached(
    [
      'chotot-analyze',
      opts.query,
      opts.category ?? '',
      opts.region ?? '',
      opts.minPrice ?? '',
      opts.maxPrice ?? '',
      opts.listingType ?? '',
      matchAll,
      opts.priceCheck ?? '',
    ],
    async () => {
      // Fetch 2 pages of 50 (up to 100 comparable listings).
      const pages = await Promise.all([
        fetchChototJson(buildChototSearchUrl({ ...opts, limit: 50, offset: 0 })),
        fetchChototJson(buildChototSearchUrl({ ...opts, limit: 50, offset: 50 })),
      ]);

      const seenIds = new Set<string>();
      const allAds: ChototAdSummary[] = [];
      for (const page of pages) {
        const ads = Array.isArray(page.ads) ? page.ads : [];
        for (const raw of ads) {
          const parsed = parseChototAd(raw);
          if (parsed && !seenIds.has(parsed.listId)) {
            seenIds.add(parsed.listId);
            allAds.push(parsed);
          }
        }
      }

      const types = new Set(allAds.map((a) => a.listingType).filter(Boolean));
      const mixedListingTypes = types.has('s') && types.has('u');

      const matched =
        matchAll && opts.query.trim()
          ? allAds.filter((a) => matchesAllTokens(opts.query, `${a.subject} ${a.body ?? ''}`))
          : allAds;

      const prices = matched.map((a) => a.priceVnd).filter((p): p is number => p !== null && p > 0);

      const stats = computePriceStats(prices, opts.priceCheck);
      const warnings: string[] = [
        'Asking prices only (Chợ Tốt does not publish actual closed sale prices).',
      ];
      if (mixedListingTypes && !opts.listingType) {
        warnings.push(
          'Sample mixes sale and rental ads! Pass listingType="sale" for accurate purchase price statistics.',
        );
      }
      if (allAds.length > matched.length) {
        warnings.push(
          `Excluded ${allAds.length - matched.length}/${allAds.length} listings that did not match all query tokens.`,
        );
      }

      return {
        stats,
        fetchedCount: allAds.length,
        matchedCount: matched.length,
        mixedListingTypes,
        warnings,
      };
    },
    CHOTOT_CACHE_TTL_MS,
  );
}

export function formatVnd(amount: number): string {
  return `₫${Math.round(amount).toLocaleString('vi-VN')}`;
}
