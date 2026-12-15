import crypto from 'node:crypto';
import { fetchWithLightpanda, isLightpandaConfigured } from '../browser/lightpanda.js';
import { cached } from '../utils/cache.js';
import { ToolError } from '../utils/errors.js';

const LAZADA_WWW = 'https://www.lazada.vn';
const LAZADA_REVIEWS = 'https://my.lazada.vn';
const LAZADA_MTOP = 'https://acs-m.lazada.vn';
const MTOP_API = 'mtop.global.detail.web.getDetailInfo';
const MTOP_APP_KEY = '24677475';
const MTOP_JSV = '2.7.3';
const LAZADA_CACHE_TTL_MS = 60_000;
const DEFAULT_TIMEOUT_MS = 18_000;

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

export type LazadaFetchMode = 'auto' | 'http' | 'lightpanda';
export type LazadaSort = 'popularity' | 'price_asc' | 'price_desc';
export type LazadaReviewSort = 'relevance' | 'recent' | 'media';

export interface LazadaSearchItem {
  itemId: string;
  skuId: string | null;
  name: string;
  priceVnd: number | null;
  originalPriceVnd: number | null;
  discount: string | null;
  rating: number | null;
  reviewCount: number | null;
  soldText: string | null;
  sellerName: string | null;
  location: string | null;
  isLazMall: boolean;
  url: string;
  image: string | null;
}

export interface LazadaSearchResult {
  query: string;
  page: number;
  totalEstimated: number | null;
  via: 'http' | 'lightpanda';
  items: LazadaSearchItem[];
}

export interface LazadaVariant {
  skuId: string;
  options: Record<string, string>;
  priceVnd: number | null;
  originalPriceVnd: number | null;
  inStock: boolean | null;
  stockText: string | null;
}

export interface LazadaProductDetail {
  itemId: string;
  defaultSkuId: string | null;
  name: string;
  url: string;
  brand: string | null;
  categoryPath: string[];
  priceVnd: number | null;
  originalPriceVnd: number | null;
  discountPercent: number | null;
  inStock: boolean | null;
  stockText: string | null;
  rating: number | null;
  reviewCount: number | null;
  isLazMall: boolean;
  sellerName: string | null;
  sellerPositivePercent: number | null;
  deliverySummary: string | null;
  estimatedDelivery: string | null;
  warranties: string[];
  specifications: Record<string, string>;
  variants: LazadaVariant[];
  images: string[];
  via: 'mtop' | 'lightpanda';
}

export interface LazadaReviewItem {
  id: string | null;
  rating: number | null;
  author: string;
  variant: string | null;
  content: string;
  postedAt: string | null;
  verifiedPurchase: boolean;
  likes: number | null;
  hasMedia: boolean;
  reply: string | null;
}

export interface LazadaReviewsResult {
  itemId: string;
  itemTitle: string | null;
  averageRating: number | null;
  ratingCount: number | null;
  reviewCount: number | null;
  withImageCount: number | null;
  withVideoCount: number | null;
  histogram: Record<string, number> | null;
  page: number;
  totalItems: number | null;
  reviews: LazadaReviewItem[];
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

function absLazadaUrl(raw: unknown): string | null {
  const s = asStr(raw);
  if (!s) return null;
  if (s.startsWith('//')) return `https:${s}`;
  if (s.startsWith('/')) return `${LAZADA_WWW}${s}`;
  return s;
}

export function lazadaFetchMode(env: NodeJS.ProcessEnv = process.env): LazadaFetchMode {
  const raw = env.LAZADA_FETCH_MODE?.trim().toLowerCase();
  if (raw === 'http' || raw === 'lightpanda' || raw === 'auto') return raw;
  return 'auto';
}

/**
 * Parse a Lazada VN product ID or URL (`-i<itemId>-s<skuId>.html` or `/products/...-i<itemId>.html`).
 */
export function parseLazadaRef(input: string): { itemId: string; skuId?: string } | null {
  const trimmed = input.trim();
  if (/^\d{6,16}$/.test(trimmed)) return { itemId: trimmed };

  const fullMatch = trimmed.match(/-i(\d{6,16})(?:-s(\d{6,20}))?\.html/i);
  if (fullMatch) {
    return {
      itemId: fullMatch[1],
      ...(fullMatch[2] ? { skuId: fullMatch[2] } : {}),
    };
  }
  const shortMatch = trimmed.match(/\/products\/(?:pdp-)?i(\d{6,16})\.html/i);
  if (shortMatch) return { itemId: shortMatch[1] };

  return null;
}

/**
 * Detect Lazada / Alibaba bot-check interstitials or HTTP 403/429 challenges.
 */
export function isLazadaChallenge(body: string, status?: number): boolean {
  if (status === 403 || status === 429) return true;
  const lower = body.toLowerCase();
  return (
    lower.includes('_____tmd_____/punish') ||
    lower.includes('x5secdata') ||
    lower.includes('rgv587_flag') ||
    lower.includes('x5sec') ||
    lower.includes('/punish?')
  );
}

/**
 * Sign an Alibaba/Lazada MTOP request: MD5(`${token}&${timestamp}&${appKey}&${dataJson}`).
 */
export function signMtopRequest(
  token: string,
  timestamp: number,
  appKey: string,
  dataJson: string,
): string {
  return crypto
    .createHash('md5')
    .update(`${token}&${timestamp}&${appKey}&${dataJson}`, 'utf8')
    .digest('hex');
}

/**
 * Parse Lazada price strings such as "27.990.000 ₫", "27990000", or "1,299.00".
 */
export function parseLazadaPrice(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? value : null;
  const raw = asStr(value);
  if (!raw) return null;
  const match = raw.match(/\d[\d.,]*/);
  if (!match) return null;
  let numStr = match[0];
  const dots = (numStr.match(/\./g) ?? []).length;
  const commas = (numStr.match(/,/g) ?? []).length;

  // Vietnamese prices frequently use '.' for thousands ("27.990.000" or "550.000").
  if (dots > 1 || (dots === 1 && commas === 0 && numStr.split('.')[1]?.length === 3)) {
    numStr = numStr.replace(/\./g, '');
  }
  if (commas > 1 || (commas === 1 && dots === 0 && numStr.split(',')[1]?.length === 3)) {
    numStr = numStr.replace(/,/g, '');
  } else {
    numStr = numStr.replace(/,/g, '');
  }

  const n = Number(numStr);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
}

export function parseLazadaSearchPayload(json: unknown): {
  totalEstimated: number | null;
  items: LazadaSearchItem[];
} {
  const root = asRecord(json);
  const mods = asRecord(root.mods);
  const listItems = Array.isArray(mods.listItems) ? mods.listItems : [];

  const tipsText = asStr(asRecord(mods.resultTips).tips);
  const tipsMatch = tipsText?.match(/\d[\d.,]*/);
  const totalEstimated = tipsMatch ? parseLazadaPrice(tipsMatch[0]) : null;

  const items: LazadaSearchItem[] = [];
  for (const raw of listItems) {
    const it = asRecord(raw);
    const itemId = asStr(it.itemId) ?? asStr(it.nid);
    const name = asStr(it.name);
    if (!itemId || !name) continue;

    const icons = Array.isArray(it.icons) ? it.icons : [];
    const isLazMall =
      Boolean(it.isLazMall) ||
      icons.some((ic) => {
        const rec = asRecord(ic);
        const alias = (asStr(rec.alias) ?? '').toLowerCase();
        const text = (asStr(rec.text) ?? '').toLowerCase();
        return alias.includes('lazmall') || text.includes('lazmall');
      });

    const url =
      absLazadaUrl(it.itemUrl) ??
      absLazadaUrl(it.productUrl) ??
      `${LAZADA_WWW}/products/pdp-i${itemId}.html`;

    items.push({
      itemId,
      skuId: asStr(it.skuId),
      name,
      priceVnd: parseLazadaPrice(it.price ?? it.priceShow),
      originalPriceVnd: parseLazadaPrice(it.originalPrice ?? it.originalPriceShow),
      discount: asStr(it.discount),
      rating: asNum(it.ratingScore),
      reviewCount: asNum(it.review),
      soldText: asStr(it.itemSoldCntShow),
      sellerName: asStr(it.sellerName),
      location: asStr(it.location),
      isLazMall,
      url,
      image: absLazadaUrl(it.image),
    });
  }

  return { totalEstimated, items };
}

function parseSkuPrice(skuInfo: Record<string, unknown>): {
  priceVnd: number | null;
  originalPriceVnd: number | null;
  discountPercent: number | null;
} {
  const priceObj = asRecord(skuInfo.price);
  const sale = asRecord(priceObj.salePrice);
  const orig = asRecord(priceObj.originalPrice);

  const priceVnd = parseLazadaPrice(sale.value ?? sale.text ?? priceObj.salePrice);
  const originalPriceVnd = parseLazadaPrice(orig.value ?? orig.text ?? priceObj.originalPrice);
  let discountPercent: number | null = null;
  const discMatch = (asStr(priceObj.discount) ?? '').match(/(\d+(?:\.\d+)?)\s*%/);
  if (discMatch) {
    discountPercent = Math.round(Number(discMatch[1]));
  } else if (priceVnd !== null && originalPriceVnd !== null && originalPriceVnd > priceVnd) {
    discountPercent = Math.round((1 - priceVnd / originalPriceVnd) * 100);
  }
  return { priceVnd, originalPriceVnd, discountPercent };
}

function parseSkuStock(skuInfo: Record<string, unknown>): {
  inStock: boolean | null;
  stockText: string | null;
} {
  const quantity = asRecord(skuInfo.quantity);
  const limit = asRecord(quantity.limit);
  const max = asNum(limit.max);
  const op = asRecord(skuInfo.operation);
  const opType = asStr(op.type);
  let inStock: boolean | null = null;
  if (max !== null) inStock = max > 0;
  else if (opType) inStock = opType === 'default' || opType === 'buyNow';
  const stockText = asStr(quantity.text) ?? asStr(op.text);
  return { inStock, stockText };
}

export function parseLazadaProductModule(
  moduleJson: unknown,
  fallbackItemId: string,
  via: 'mtop' | 'lightpanda' = 'mtop',
): LazadaProductDetail {
  const mod = asRecord(moduleJson);
  const product = asRecord(mod.product);
  const primary = asRecord(mod.primaryKey);
  const tracking = asRecord(mod.tracking);
  const review = asRecord(mod.review);
  const skuInfos = asRecord(mod.skuInfos);

  const defaultSkuId = asStr(primary.defaultSkuId) ?? asStr(primary.skuId);
  const firstSkuKey = Object.keys(skuInfos)[0];
  const defaultSkuInfo = asRecord(
    (defaultSkuId ? skuInfos[defaultSkuId] : undefined) ??
      skuInfos['0'] ??
      (firstSkuKey ? skuInfos[firstSkuKey] : {}),
  );

  const itemId =
    asStr(primary.itemId) ??
    asStr(tracking.pdt_sku) ??
    asStr(defaultSkuInfo.itemId) ??
    fallbackItemId;
  const name = asStr(product.title) ?? asStr(tracking.pdt_name) ?? `Lazada Item ${itemId}`;
  const url = absLazadaUrl(product.link) ?? `${LAZADA_WWW}/products/pdp-i${itemId}.html`;

  const brandObj = asRecord(product.brand);
  const brand = asStr(brandObj.name);

  const crumbs = Array.isArray(mod.Breadcrumb) ? mod.Breadcrumb : [];
  const categoryPath = crumbs
    .map((c) => asStr(asRecord(c).title))
    .filter((t): t is string => t !== null);

  const pricing = parseSkuPrice(defaultSkuInfo);
  const stock = parseSkuStock(defaultSkuInfo);
  const ratingObj = asRecord(product.rating);

  const sellerObj = asRecord(mod.seller);
  const posRating = asRecord(sellerObj.positiveSellerRating);
  const posMatch = (asStr(posRating.value) ?? '').match(/(\d+(?:\.\d+)?)\s*%/);

  const delivInfo = asRecord(asRecord(mod.deliveryOptionsInfo)[defaultSkuId ?? '0']);
  const deliverySummary = asStr(delivInfo.deliveryOptionDesc);
  const estimatedDelivery = asStr(delivInfo.estimateDeliveryDate);

  const rawWarranties = Array.isArray(asRecord(mod.warranties)[defaultSkuId ?? '0'])
    ? (asRecord(mod.warranties)[defaultSkuId ?? '0'] as unknown[])
    : [];
  const warranties = rawWarranties
    .map((w) => asStr(asRecord(w).title))
    .filter((t): t is string => t !== null);

  const specsRaw = asRecord(asRecord(asRecord(mod.specifications)[defaultSkuId ?? '0']).features);
  const specifications: Record<string, string> = {};
  for (const [k, v] of Object.entries(specsRaw)) {
    const val = asStr(v);
    if (val) specifications[k] = val;
  }

  // Build option lookup + SKU variants
  const skuBase = asRecord(asRecord(mod.productOption).skuBase);
  const propNames = new Map<string, string>();
  const propValues = new Map<string, string>();
  const propsArr = Array.isArray(skuBase.properties) ? skuBase.properties : [];
  for (const rawProp of propsArr) {
    const p = asRecord(rawProp);
    const pid = asStr(p.pid);
    const pname = asStr(p.name);
    if (!pid || !pname) continue;
    propNames.set(pid, pname);
    const vals = Array.isArray(p.values) ? p.values : [];
    for (const rawVal of vals) {
      const v = asRecord(rawVal);
      const vid = asStr(v.vid);
      const vname = asStr(v.name);
      if (vid && vname) propValues.set(`${pid}:${vid}`, vname);
    }
  }

  const skusArr = Array.isArray(skuBase.skus) ? skuBase.skus : [];
  const variants: LazadaVariant[] = [];
  for (const rawSku of skusArr) {
    const s = asRecord(rawSku);
    const skuId = asStr(s.skuId);
    if (!skuId) continue;
    const options: Record<string, string> = {};
    for (const pair of (asStr(s.propPath) ?? '').split(';')) {
      const [pid, vid] = pair.split(':');
      if (pid && vid) {
        options[propNames.get(pid) ?? pid] = propValues.get(`${pid}:${vid}`) ?? vid;
      }
    }
    const info = asRecord(skuInfos[skuId]);
    const vPrice = parseSkuPrice(info);
    const vStock = parseSkuStock(info);
    variants.push({
      skuId,
      options,
      priceVnd: vPrice.priceVnd,
      originalPriceVnd: vPrice.originalPriceVnd,
      inStock: vStock.inStock,
      stockText: vStock.stockText,
    });
  }

  const galleries = asRecord(mod.skuGalleries);
  const firstGalKey = Object.keys(galleries)[0];
  const frames = (galleries[defaultSkuId ?? ''] ??
    galleries['0'] ??
    (firstGalKey ? galleries[firstGalKey] : [])) as unknown;
  const images: string[] = [];
  if (Array.isArray(frames)) {
    for (const f of frames) {
      const frame = asRecord(f);
      if (asStr(frame.type) === 'video') continue;
      const src = absLazadaUrl(frame.src);
      if (src && !images.includes(src)) images.push(src);
    }
  }

  return {
    itemId,
    defaultSkuId,
    name,
    url,
    brand,
    categoryPath,
    priceVnd: pricing.priceVnd,
    originalPriceVnd: pricing.originalPriceVnd,
    discountPercent: pricing.discountPercent,
    inStock: stock.inStock,
    stockText: stock.stockText,
    rating: asNum(review.averageRating) ?? asNum(ratingObj.score),
    reviewCount: asNum(review.reviews) ?? asNum(ratingObj.total),
    isLazMall: asStr(product.titleTag) === 'lazmallTitle',
    sellerName: asStr(sellerObj.name),
    sellerPositivePercent: posMatch ? Math.round(Number(posMatch[1])) : null,
    deliverySummary,
    estimatedDelivery,
    warranties,
    specifications,
    variants,
    images,
    via,
  };
}

export function parseLazadaReviewsPayload(json: unknown, page = 1): LazadaReviewsResult {
  const root = asRecord(json);
  const model = asRecord(root.model);
  const item = asRecord(model.item);
  const ratings = asRecord(model.ratings);
  const paging = asRecord(model.paging);

  const scores = Array.isArray(ratings.scores) ? ratings.scores : [];
  const histogram: Record<string, number> | null = scores.length
    ? Object.fromEntries(scores.slice(0, 5).map((n, idx) => [String(5 - idx), asNum(n) ?? 0]))
    : null;

  const rawItems = Array.isArray(model.items) ? model.items : [];
  const reviews: LazadaReviewItem[] = [];
  for (const raw of rawItems) {
    const r = asRecord(raw);
    const mediaList = Array.isArray(r.mediaList) ? r.mediaList : [];
    const images = Array.isArray(r.images) ? r.images : [];
    const replies = Array.isArray(r.replies) ? r.replies : [];
    const firstReply = replies.length > 0 ? asRecord(replies[0]) : {};

    reviews.push({
      id: asStr(r.reviewRateId),
      rating: asNum(r.rating),
      author: r.isAnonymous ? 'Anonymous' : (asStr(r.buyerName) ?? 'Buyer'),
      variant: asStr(r.skuInfo),
      content: asStr(r.reviewContent) ?? asStr(r.reviewTitle) ?? '(no written comment)',
      postedAt: asStr(r.reviewTime),
      verifiedPurchase: Boolean(r.isPurchased),
      likes: asNum(r.likeCount) ?? asNum(r.upVotes),
      hasMedia: images.length > 0 || mediaList.length > 0,
      reply: asStr(firstReply.reviewContent) ?? asStr(firstReply.content),
    });
  }

  return {
    itemId: asStr(item.itemId) ?? '',
    itemTitle: asStr(item.itemTitle),
    averageRating: asNum(ratings.average),
    ratingCount: asNum(ratings.rateCount),
    reviewCount: asNum(ratings.reviewCount),
    withImageCount: asNum(ratings.withImageCount),
    withVideoCount: asNum(ratings.withVideoCount),
    histogram,
    page,
    totalItems: asNum(paging.totalItems),
    reviews,
  };
}

function blockedError(context: string): ToolError {
  const hint = isLightpandaConfigured()
    ? 'Even Lightpanda CDP hit Lazada anti-bot verification. Try again later or route traffic through a clean VN residential IP.'
    : 'Tip: start Lightpanda (`lightpanda serve --host 127.0.0.1 --port 9222`) and set LIGHTPANDA_CDP_URL=ws://127.0.0.1:9222 for automatic browser fallback, or use a clean VN IP.';
  return new ToolError(`Lazada VN blocked the ${context} request with a bot check. ${hint}`);
}

export interface SearchLazadaOptions {
  query: string;
  page?: number;
  sort?: LazadaSort;
  minPrice?: number;
  maxPrice?: number;
  minRating?: number;
}

export async function searchLazadaVN(opts: SearchLazadaOptions): Promise<LazadaSearchResult> {
  const page = Math.max(1, Math.floor(opts.page ?? 1));
  const sort = opts.sort ?? 'popularity';
  const mode = lazadaFetchMode();

  return cached(
    [
      'lazada-search',
      opts.query,
      page,
      sort,
      opts.minPrice ?? '',
      opts.maxPrice ?? '',
      opts.minRating ?? '',
      mode,
    ],
    async () => {
      const qs = new URLSearchParams({ q: opts.query.trim(), page: String(page) });
      if (sort === 'price_asc') qs.set('sort', 'priceasc');
      else if (sort === 'price_desc') qs.set('sort', 'pricedesc');

      if (opts.minPrice !== undefined || opts.maxPrice !== undefined) {
        const lo = opts.minPrice !== undefined ? Math.max(0, Math.floor(opts.minPrice)) : 0;
        const hi =
          opts.maxPrice !== undefined && opts.maxPrice >= lo
            ? String(Math.ceil(opts.maxPrice))
            : '';
        qs.set('price', `${lo}-${hi}`);
      }
      if (opts.minRating !== undefined) {
        qs.set('rating', String(Math.min(5, Math.max(1, Math.floor(opts.minRating)))));
      }

      const tryLightpanda = async (): Promise<LazadaSearchResult> => {
        const lpUrl = `${LAZADA_WWW}/catalog/?${qs.toString()}`;
        const lpRes = await fetchWithLightpanda(lpUrl, {
          waitUntil: 'domcontentloaded',
          waitMs: 1500,
          windowVar: 'pageData',
        });
        if (isLazadaChallenge(lpRes.html)) throw blockedError('search');
        const parsed = parseLazadaSearchPayload(lpRes.windowData);
        if (parsed.items.length === 0 && !lpRes.windowData) {
          throw new ToolError(
            'Lightpanda loaded Lazada search page but `window.pageData` was empty.',
          );
        }
        return {
          query: opts.query,
          page,
          totalEstimated: parsed.totalEstimated,
          via: 'lightpanda',
          items: parsed.items,
        };
      };

      if (mode === 'lightpanda') return tryLightpanda();

      const ajaxQs = new URLSearchParams(qs);
      ajaxQs.set('ajax', 'true');
      const url = `${LAZADA_WWW}/catalog/?${ajaxQs.toString()}`;

      let text: string;
      let status: number;
      try {
        const res = await fetch(url, {
          headers: {
            accept: 'application/json, text/plain, */*',
            'x-requested-with': 'XMLHttpRequest',
            referer: `${LAZADA_WWW}/`,
            'user-agent': UA,
            'accept-language': 'vi-VN,vi;q=0.9,en;q=0.8',
          },
          signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
        });
        status = res.status;
        text = await res.text();
      } catch (err) {
        if (mode === 'auto' && isLightpandaConfigured()) return tryLightpanda();
        throw new ToolError(
          `Lazada VN search request failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }

      if (isLazadaChallenge(text, status)) {
        if (mode === 'auto' && isLightpandaConfigured()) return tryLightpanda();
        throw blockedError('search');
      }

      try {
        const payload = JSON.parse(text) as unknown;
        const parsed = parseLazadaSearchPayload(payload);
        return {
          query: opts.query,
          page,
          totalEstimated: parsed.totalEstimated,
          via: 'http',
          items: parsed.items,
        };
      } catch {
        if (mode === 'auto' && isLightpandaConfigured()) return tryLightpanda();
        throw new ToolError('Lazada VN returned a non-JSON search response.');
      }
    },
    LAZADA_CACHE_TTL_MS,
  );
}

function extractH5TokenFromSetCookies(
  headers: Headers,
): { token: string; cookieHeader: string } | null {
  const getSetCookie = (headers as unknown as { getSetCookie?: () => string[] }).getSetCookie;
  const setCookies = typeof getSetCookie === 'function' ? getSetCookie.call(headers) : [];
  if (setCookies.length === 0) {
    const single = headers.get('set-cookie');
    if (single) setCookies.push(single);
  }
  const pairs: string[] = [];
  let token: string | null = null;
  for (const raw of setCookies) {
    const kv = raw.split(';', 1)[0]?.trim();
    if (!kv) continue;
    pairs.push(kv);
    if (kv.startsWith('_m_h5_tk=')) {
      const val = kv.slice('_m_h5_tk='.length);
      token = val.split('_', 1)[0] || null;
    }
  }
  if (!token) return null;
  return { token, cookieHeader: pairs.join('; ') };
}

function buildMtopDetailUrl(token: string, body: string): string {
  const t = Date.now();
  const sign = signMtopRequest(token, t, MTOP_APP_KEY, body);
  const qs = new URLSearchParams({
    jsv: MTOP_JSV,
    appKey: MTOP_APP_KEY,
    t: String(t),
    sign,
    api: MTOP_API,
    v: '1.0',
    type: 'originaljson',
    isSec: '1',
    AntiCreep: 'true',
    timeout: '20000',
    dataType: 'json',
    sessionOption: 'AutoLoginOnly',
    'x-i18n-language': 'vi',
    'x-i18n-regionID': 'VN',
  });
  return `${LAZADA_MTOP}/h5/${MTOP_API.toLowerCase()}/1.0/?${qs.toString()}`;
}

export async function getLazadaProductVN(refInput: string): Promise<LazadaProductDetail> {
  const ref = parseLazadaRef(refInput);
  if (!ref) {
    throw new ToolError(
      'Invalid Lazada VN product reference. Pass a numeric itemId (e.g. "3544945444") or a lazada.vn product URL.',
    );
  }

  const mode = lazadaFetchMode();
  return cached(
    ['lazada-product', ref.itemId, mode],
    async () => {
      const pageUrl = `${LAZADA_WWW}/products/pdp-i${ref.itemId}.html`;

      const tryLightpanda = async (): Promise<LazadaProductDetail> => {
        const lpRes = await fetchWithLightpanda(pageUrl, {
          waitUntil: 'domcontentloaded',
          waitMs: 1800,
          windowVar: 'pageData',
        });
        if (isLazadaChallenge(lpRes.html)) throw blockedError('product detail');
        const pageData = asRecord(lpRes.windowData);
        const modData = asRecord(pageData.data ?? pageData);
        const moduleRaw = modData.module ?? pageData.module ?? pageData;
        const moduleObj =
          typeof moduleRaw === 'string' ? (JSON.parse(moduleRaw) as unknown) : moduleRaw;
        return parseLazadaProductModule(moduleObj, ref.itemId, 'lightpanda');
      };

      if (mode === 'lightpanda') return tryLightpanda();

      const body = JSON.stringify({
        deviceType: 'pc',
        path: pageUrl,
        uri: `pdp-i${ref.itemId}`,
        headerParams: JSON.stringify({ 'user-agent': UA }),
        cookieParams: '{}',
        requestParams: '{}',
      });
      const formBody = new URLSearchParams({ data: body }).toString();

      let cookieHeader = '';
      let token = '';

      for (let attempt = 0; attempt < 2; attempt++) {
        let res: Response;
        try {
          res = await fetch(buildMtopDetailUrl(token, body), {
            method: 'POST',
            headers: {
              accept: 'application/json',
              'content-type': 'application/x-www-form-urlencoded',
              origin: LAZADA_WWW,
              referer: pageUrl,
              'user-agent': UA,
              ...(cookieHeader ? { cookie: cookieHeader } : {}),
            },
            body: formBody,
            signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
          });
        } catch (err) {
          if (mode === 'auto' && isLightpandaConfigured()) return tryLightpanda();
          throw new ToolError(
            `Lazada mtop request failed: ${err instanceof Error ? err.message : String(err)}`,
          );
        }

        const text = await res.text();
        if (isLazadaChallenge(text, res.status)) {
          if (mode === 'auto' && isLightpandaConfigured()) return tryLightpanda();
          throw blockedError('product detail');
        }

        let payload: Record<string, unknown>;
        try {
          payload = asRecord(JSON.parse(text));
        } catch {
          if (mode === 'auto' && isLightpandaConfigured()) return tryLightpanda();
          throw new ToolError('Lazada mtop returned non-JSON response.');
        }

        const retArr = Array.isArray(payload.ret) ? payload.ret : [];
        const ret = String(retArr[0] ?? '');

        if (ret.includes('RGV587') || ret.includes('USER_VALIDATE')) {
          if (mode === 'auto' && isLightpandaConfigured()) return tryLightpanda();
          throw blockedError('product detail');
        }

        if ((ret.includes('TOKEN') || ret.includes('ILLEGAL_ACCESS')) && attempt === 0) {
          const minted = extractH5TokenFromSetCookies(res.headers);
          if (minted) {
            token = minted.token;
            cookieHeader = minted.cookieHeader;
            continue;
          }
        }

        const dataObj = asRecord(payload.data);
        const rawMod = dataObj.module;
        const moduleObj = typeof rawMod === 'string' ? (JSON.parse(rawMod) as unknown) : rawMod;
        if (!moduleObj || typeof moduleObj !== 'object') {
          if (mode === 'auto' && isLightpandaConfigured()) return tryLightpanda();
          throw new ToolError(
            `Lazada product ${ref.itemId} returned empty module (${ret || 'not found'}).`,
          );
        }
        return parseLazadaProductModule(moduleObj, ref.itemId, 'mtop');
      }

      if (mode === 'auto' && isLightpandaConfigured()) return tryLightpanda();
      throw blockedError('product detail');
    },
    LAZADA_CACHE_TTL_MS,
  );
}

export interface GetLazadaReviewsOptions {
  page?: number;
  pageSize?: number;
  rating?: number;
  sort?: LazadaReviewSort;
}

export async function getLazadaReviewsVN(
  refInput: string,
  opts: GetLazadaReviewsOptions = {},
): Promise<LazadaReviewsResult> {
  const ref = parseLazadaRef(refInput);
  if (!ref) {
    throw new ToolError(
      'Invalid Lazada VN product reference. Pass a numeric itemId or a lazada.vn product URL.',
    );
  }
  const page = Math.max(1, Math.floor(opts.page ?? 1));
  const pageSize = Math.max(1, Math.min(20, Math.floor(opts.pageSize ?? 10)));
  const rating = opts.rating ? Math.min(5, Math.max(1, Math.floor(opts.rating))) : 0;
  const sortCode = opts.sort === 'recent' ? 1 : opts.sort === 'media' ? 2 : 0;

  return cached(
    ['lazada-reviews', ref.itemId, page, pageSize, rating, sortCode],
    async () => {
      const qs = new URLSearchParams({
        itemId: ref.itemId,
        pageSize: String(pageSize),
        filter: String(rating),
        sort: String(sortCode),
        pageNo: String(page),
      });
      const url = `${LAZADA_REVIEWS}/pdp/review/getReviewList?${qs.toString()}`;

      let res: Response;
      try {
        res = await fetch(url, {
          headers: {
            accept: 'application/json, text/plain, */*',
            'x-requested-with': 'XMLHttpRequest',
            referer: `${LAZADA_WWW}/products/pdp-i${ref.itemId}.html`,
            'user-agent': UA,
          },
          signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
        });
      } catch (err) {
        throw new ToolError(
          `Lazada reviews request failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }

      const text = await res.text();
      if (isLazadaChallenge(text, res.status)) throw blockedError('reviews');

      let payload: unknown;
      try {
        payload = JSON.parse(text);
      } catch {
        throw new ToolError('Lazada VN returned non-JSON review response.');
      }
      return parseLazadaReviewsPayload(payload, page);
    },
    LAZADA_CACHE_TTL_MS,
  );
}
