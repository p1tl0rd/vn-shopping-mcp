import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  fetchWithLightpanda,
  isLightpandaConfigured,
  lightpandaCdpUrl,
  lightpandaTimeoutMs,
} from '../src/browser/lightpanda.js';
import {
  BASE_URL,
  BROWSER_ENGINE,
  CURRENCY,
  DOMAIN,
  LOCALE,
  TIMEZONE,
} from '../src/browser/session.js';
import {
  buildChototSearchUrl,
  computePriceStats,
  matchesAllTokens,
  normalizeVietnamese,
  parseChototAd,
  parseChototListingId,
  sortChototAds,
} from '../src/platforms/chotot.js';
import {
  isLazadaChallenge,
  lazadaFetchMode,
  parseLazadaPrice,
  parseLazadaProductModule,
  parseLazadaRef,
  parseLazadaReviewsPayload,
  parseLazadaSearchPayload,
  signMtopRequest,
} from '../src/platforms/lazada.js';
import {
  getTikTokProvider,
  isTikTokSecurityCheck,
  parseTikTokProductRef,
} from '../src/platforms/tiktok.js';
import {
  FOLLOWING_BUTTON,
  FOLLOW_BUTTON,
  LIKE_BUTTON,
  VOUCHER_BUTTON,
  VOUCHER_CLAIM,
} from '../src/tools/actions.js';
import { ADD_TO_CART, DECREASE, DELETE, INCREASE } from '../src/tools/cart.js';
import { registerChototTools } from '../src/tools/chotot.js';
import { registerDiscoverTools } from '../src/tools/discover.js';
import { registerFlashSaleTools } from '../src/tools/flashsale.js';
import { registerLazadaTools } from '../src/tools/lazada.js';
import { registerProductTools } from '../src/tools/product.js';
import {
  filterAccessoryNoise,
  formatMultiPlatformResults,
  mergeAndRankListings,
  registerResearchTools,
} from '../src/tools/research.js';
import type { UnifiedListing } from '../src/tools/research.js';
import { registerReviewTools } from '../src/tools/reviews.js';
import { registerSearchTools } from '../src/tools/search.js';
import { registerShopTools } from '../src/tools/shop.js';
import { registerStatusTools } from '../src/tools/status.js';
import { registerVariantTools } from '../src/tools/variants.js';
import { ToolError } from '../src/utils/errors.js';

// ─── Shopee VN defaults & 100% free open-source browser engine ───────────────

test('Shopee defaults: configured for shopee.vn / vi-VN / Asia/Ho_Chi_Minh / VND and free Apostate engine', () => {
  if (!process.env.SHOPEE_DOMAIN) {
    assert.equal(DOMAIN, 'shopee.vn');
    assert.equal(BASE_URL, 'https://shopee.vn');
    assert.equal(LOCALE, 'vi-VN');
    assert.equal(TIMEZONE, 'Asia/Ho_Chi_Minh');
    assert.equal(CURRENCY, 'VND');
  }
  if (!process.env.SHOPEE_BROWSER) {
    assert.equal(BROWSER_ENGINE, 'apostate');
  }
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
    dependencies: Record<string, string>;
  };
  assert.equal(pkg.dependencies.cloakbrowser, undefined);
  assert.ok(pkg.dependencies['@heretic-tech/apostate']);
  assert.ok(pkg.dependencies.patchright);
});

test('Vietnamese UI button regexes match Shopee VN labels', () => {
  assert.match('Thêm Vào Giỏ Hàng', new RegExp(ADD_TO_CART, 'i'));
  assert.match('Tăng', new RegExp(INCREASE, 'i'));
  assert.match('Giảm', new RegExp(DECREASE, 'i'));
  assert.match('Xóa', new RegExp(DELETE, 'i'));
  assert.match('Xoá', new RegExp(DELETE, 'i'));
  assert.match('Lưu', new RegExp(VOUCHER_CLAIM, 'i'));
  assert.match('Lưu', new RegExp(VOUCHER_BUTTON, 'i'));
  assert.match('Dùng ngay', new RegExp(VOUCHER_BUTTON, 'i'));
  assert.match('Đã thích (1,2k)', new RegExp(LIKE_BUTTON, 'i'));
  assert.match('Theo Dõi', new RegExp(FOLLOW_BUTTON, 'i'));
  assert.match('Đang Theo Dõi', new RegExp(FOLLOWING_BUTTON, 'i'));
});

// ─── Lightpanda CDP client config & errors ───────────────────────────────────

test('Lightpanda config: parses valid CDP endpoints and rejects unsupported schemes', () => {
  assert.equal(lightpandaCdpUrl({}), undefined);
  assert.equal(isLightpandaConfigured({}), false);
  assert.equal(
    lightpandaCdpUrl({ LIGHTPANDA_CDP_URL: 'ws://127.0.0.1:9222' }),
    'ws://127.0.0.1:9222',
  );
  assert.equal(isLightpandaConfigured({ LIGHTPANDA_CDP_URL: 'http://localhost:9222' }), true);
  assert.throws(() => lightpandaCdpUrl({ LIGHTPANDA_CDP_URL: 'ftp://127.0.0.1:9222' }), ToolError);
  assert.throws(() => lightpandaCdpUrl({ LIGHTPANDA_CDP_URL: 'not-a-url' }), ToolError);
  assert.equal(lightpandaTimeoutMs({ LIGHTPANDA_TIMEOUT_MS: '5000' }), 5000);
  assert.equal(lightpandaTimeoutMs({ LIGHTPANDA_TIMEOUT_MS: '100' }), 20_000);
});

test('fetchWithLightpanda: fails clearly when LIGHTPANDA_CDP_URL is unset', async () => {
  const prev = process.env.LIGHTPANDA_CDP_URL;
  delete process.env.LIGHTPANDA_CDP_URL;
  try {
    await assert.rejects(
      () => fetchWithLightpanda('https://cellphones.com.vn'),
      /LIGHTPANDA_CDP_URL/,
    );
  } finally {
    if (prev !== undefined) process.env.LIGHTPANDA_CDP_URL = prev;
  }
});

// ─── Chợ Tốt adapter ─────────────────────────────────────────────────────────

test('Chợ Tốt: normalizeVietnamese and matchesAllTokens counter OR-matching', () => {
  assert.equal(normalizeVietnamese('Điện Thoại Đẹp'), 'dien thoai dep');
  assert.equal(
    matchesAllTokens('canon powershot v1', 'Bán máy ảnh Canon PowerShot V1 fullbox'),
    true,
  );
  // Gateway returns Honda Winner V1 for "canon powershot v1" -> must be rejected
  assert.equal(matchesAllTokens('canon powershot v1', 'Honda Winner V1 chính chủ biển SG'), false);
  assert.equal(matchesAllTokens('điện thoại iphone 13', 'Dien thoai Apple iPhone 13 128GB'), true);
  // Substring traps: "3d" must not match HP laser printer model codes like M203D / 203dn,
  // and "in" must not match inside "pin" or "chinh".
  assert.equal(matchesAllTokens('may in 3d', 'Máy in HP LaserJet Pro M203dn cũ'), false);
  assert.equal(matchesAllTokens('may in 3d', 'Máy in laser HP M203D in 2 mặt'), false);
  assert.equal(matchesAllTokens('may in 3d', 'Máy tính pin trâu đồ họa 3D'), false);
  assert.equal(matchesAllTokens('may in 3d', 'Máy in 3D Bambu Lab A1 Mini 400h'), true);
  // Compound letter+digit spellings should still match spaced queries
  assert.equal(matchesAllTokens('ender 3', 'Creality Ender3 Pro kèm nhựa PLA'), true);
  assert.equal(matchesAllTokens('iphone 13 128', 'Bán iPhone13 128GB quốc tế'), true);
});

test('Chợ Tốt: buildChototSearchUrl builds verified params only and rejects bad names', () => {
  const url = buildChototSearchUrl({
    query: 'iphone 13',
    category: 'phone',
    region: 'hcm',
    minPrice: 2_000_000,
    maxPrice: 9_000_000,
    listingType: 'sale',
    limit: 120,
    offset: 50,
  });
  const parsed = new URL(url);
  assert.equal(parsed.searchParams.get('q'), 'iphone 13');
  assert.equal(parsed.searchParams.get('cg'), '5010');
  assert.equal(parsed.searchParams.get('region_v2'), '13000');
  assert.equal(parsed.searchParams.get('price'), '2000000-9000000');
  assert.equal(parsed.searchParams.get('st'), 's');
  assert.equal(parsed.searchParams.get('limit'), '50'); // clamped to 50
  assert.equal(parsed.searchParams.get('o'), '50');
  assert.equal(parsed.searchParams.get('sort'), null);

  assert.throws(() => buildChototSearchUrl({ query: 'x', region: 'atlantis' }), ToolError);
  assert.throws(() => buildChototSearchUrl({ query: 'x', category: 'spaceships' }), ToolError);
});

test('Chợ Tốt: parseChototListingId, parseChototAd, sortChototAds', () => {
  assert.equal(parseChototListingId('134381902'), '134381902');
  assert.equal(
    parseChototListingId(
      'https://www.chotot.com/mua-ban-dien-thoai-quan-1-tp-ho-chi-minh/134381902.htm',
    ),
    '134381902',
  );
  assert.equal(parseChototListingId('https://shopee.vn/product/1/2'), null);

  const ad1 = parseChototAd({
    list_id: 1001,
    subject: 'iPhone 13 128GB',
    price: 7_500_000,
    region_name: 'TP Hồ Chí Minh',
    area_name: 'Quận 1',
    type: 's',
    company_ad: false,
  });
  const ad2 = parseChototAd({
    list_id: 1002,
    subject: 'iPhone 13 Pro',
    price: 9_200_000,
  });
  assert.ok(ad1 && ad2);
  assert.equal(ad1.url, 'https://www.chotot.com/1001.htm');
  assert.equal(sortChototAds([ad2, ad1], 'price_asc')[0].listId, '1001');
  assert.equal(sortChototAds([ad1, ad2], 'price_desc')[0].listId, '1002');
});

test('Chợ Tốt: computePriceStats removes IQR outliers and evaluates priceCheck', () => {
  // 50,000 (case) and 95,000,000 (typo/scam) should be trimmed as IQR outliers
  const prices = [
    50_000, 6_200_000, 6_500_000, 6_800_000, 7_000_000, 7_200_000, 7_500_000, 7_800_000, 95_000_000,
  ];
  const stats = computePriceStats(prices, 6_000_000);
  assert.ok(stats);
  assert.equal(stats.rawCount, 9);
  assert.equal(stats.outliersRemoved, 2);
  assert.equal(stats.sampleSize, 7);
  assert.equal(stats.min, 6_200_000);
  assert.equal(stats.max, 7_800_000);
  assert.equal(stats.median, 7_000_000);
  assert.equal(stats.priceCheck?.position, 'below_typical');

  const high = computePriceStats(prices, 8_500_000);
  assert.equal(high?.priceCheck?.position, 'above_typical');
  assert.equal(computePriceStats([]), null);
});

// ─── Lazada VN adapter ───────────────────────────────────────────────────────

test('Lazada VN: ref parsing, challenge detection, MD5 signing, and price parsing', () => {
  assert.equal(lazadaFetchMode({}), 'auto');
  assert.equal(lazadaFetchMode({ LAZADA_FETCH_MODE: 'lightpanda' }), 'lightpanda');

  assert.deepEqual(parseLazadaRef('3544945444'), { itemId: '3544945444' });
  assert.deepEqual(
    parseLazadaRef(
      'https://www.lazada.vn/products/tai-nghe-abc-i3544945444-s23395348311.html?spm=1',
    ),
    { itemId: '3544945444', skuId: '23395348311' },
  );
  assert.deepEqual(parseLazadaRef('https://www.lazada.vn/products/pdp-i3544945444.html'), {
    itemId: '3544945444',
  });
  assert.equal(parseLazadaRef('https://shopee.vn/product/1/2'), null);

  assert.equal(
    isLazadaChallenge('<script src="/_____tmd_____/punish?x5secdata=abc"></script>', 200),
    true,
  );
  assert.equal(isLazadaChallenge('ok', 429), true);
  assert.equal(isLazadaChallenge('{"mods":{"listItems":[]}}', 200), false);

  const expectedSig = crypto
    .createHash('md5')
    .update('tok123&1700000000000&24677475&{"a":1}')
    .digest('hex');
  assert.equal(signMtopRequest('tok123', 1700000000000, '24677475', '{"a":1}'), expectedSig);

  assert.equal(parseLazadaPrice('27.990.000 ₫'), 27_990_000);
  assert.equal(parseLazadaPrice('₫550.000'), 550_000);
  assert.equal(parseLazadaPrice('1,250,000'), 1_250_000);
  assert.equal(parseLazadaPrice(199000), 199_000);
});

test('Lazada VN: search, product module, and review payload parsers', () => {
  const search = parseLazadaSearchPayload({
    mods: {
      resultTips: { tips: '1.234 items found for "chuột"' },
      listItems: [
        {
          itemId: '987654321',
          name: 'Chuột Không Dây Logitech',
          price: '450.000 ₫',
          originalPrice: '600.000 ₫',
          discount: '-25%',
          ratingScore: '4.9',
          review: 120,
          itemSoldCntShow: 'Đã bán 500',
          sellerName: 'Logitech Flagship',
          location: 'Hồ Chí Minh',
          icons: [{ alias: 'LazMall' }],
          itemUrl: '//www.lazada.vn/products/chuot-i987654321.html',
        },
      ],
    },
  });
  assert.equal(search.totalEstimated, 1234);
  assert.equal(search.items.length, 1);
  assert.equal(search.items[0].priceVnd, 450_000);
  assert.equal(search.items[0].isLazMall, true);
  assert.equal(search.items[0].url, 'https://www.lazada.vn/products/chuot-i987654321.html');

  const pdp = parseLazadaProductModule(
    {
      product: { title: 'Bàn phím cơ', titleTag: 'lazmallTitle', brand: { name: 'Keychron' } },
      primaryKey: { itemId: '11223344', defaultSkuId: '9988' },
      skuInfos: {
        '9988': {
          price: {
            salePrice: { value: 1890000 },
            originalPrice: { value: 2190000 },
            discount: '-14%',
          },
          quantity: { limit: { max: 12 }, text: 'Còn 12' },
        },
      },
      seller: { name: 'Keychron Official', positiveSellerRating: { value: '98%' } },
      review: { averageRating: 4.8, reviews: 45 },
    },
    '11223344',
  );
  assert.equal(pdp.name, 'Bàn phím cơ');
  assert.equal(pdp.priceVnd, 1_890_000);
  assert.equal(pdp.discountPercent, 14);
  assert.equal(pdp.inStock, true);
  assert.equal(pdp.isLazMall, true);
  assert.equal(pdp.sellerPositivePercent, 98);

  const revs = parseLazadaReviewsPayload({
    model: {
      item: { itemId: '11223344', itemTitle: 'Bàn phím cơ' },
      ratings: { average: 4.8, rateCount: 45, reviewCount: 30, scores: [35, 7, 2, 1, 0] },
      paging: { totalItems: 30 },
      items: [
        {
          reviewRateId: 'r1',
          rating: 2,
          buyerName: 'Minh',
          reviewContent: 'Giao nhầm switch nâu',
          skuInfo: 'Đen / Red Switch',
          isPurchased: true,
          images: [{ url: '//img.lazcdn.com/1.jpg' }],
        },
      ],
    },
  });
  assert.equal(revs.averageRating, 4.8);
  assert.equal(revs.reviews[0].rating, 2);
  assert.equal(revs.reviews[0].hasMedia, true);
  assert.equal(revs.reviews[0].verifiedPurchase, true);
});

// ─── TikTok Shop VN adapter ──────────────────────────────────────────────────

test('TikTok Shop VN: ref parsing, Security Check detection, provider selection', () => {
  assert.deepEqual(parseTikTokProductRef('1729554646471512584'), {
    productId: '1729554646471512584',
    url: 'https://shop.tiktok.com/vn/pdp/1729554646471512584',
  });
  assert.deepEqual(
    parseTikTokProductRef('https://shop.tiktok.com/vn/pdp/tai-nghe-xyz/1729554646471512584'),
    {
      productId: '1729554646471512584',
      url: 'https://shop.tiktok.com/vn/pdp/tai-nghe-xyz/1729554646471512584',
    },
  );
  assert.equal(parseTikTokProductRef('https://shopee.vn/product/1/2'), null);

  assert.equal(isTikTokSecurityCheck('<html><title>Security Check</title></html>'), true);
  assert.equal(isTikTokSecurityCheck('verifycenter captcha_verify'), true);
  assert.equal(isTikTokSecurityCheck('Tai nghe Bluetooth 299.000đ'), false);

  assert.equal(getTikTokProvider({}), 'unconfigured');
  assert.equal(getTikTokProvider({ CHOCODE_API_KEY: 'k', APIFY_TOKEN: 'a' }), 'chocode');
  assert.equal(getTikTokProvider({ APIFY_TOKEN: 'a' }), 'apify');
  assert.equal(getTikTokProvider({ LIGHTPANDA_CDP_URL: 'ws://127.0.0.1:9222' }), 'lightpanda');
});

// ─── Cross-platform research helpers & MCP tool wiring ───────────────────────

test('Research helpers: filterAccessoryNoise, mergeAndRankListings, formatMultiPlatformResults', () => {
  const mk = (overrides: Partial<UnifiedListing>): UnifiedListing => ({
    platform: 'lazada',
    id: '1',
    title: 'iPhone 15 128GB',
    priceVnd: 18_500_000,
    originalPriceVnd: null,
    rating: 4.9,
    reviewCount: 50,
    soldCount: 100,
    soldText: '100 sold',
    shopName: 'Apple Store',
    isOfficial: true,
    location: 'HCM',
    condition: 'new',
    url: 'https://example.com/1',
    ...overrides,
  });

  const mixed = [
    mk({ id: 'case', title: 'Ốp lưng iPhone 15 trong suốt', priceVnd: 45_000 }),
    mk({ platform: 'shopee', id: 's1', priceVnd: 18_200_000 }),
    mk({ platform: 'lazada', id: 'l1', priceVnd: 18_500_000 }),
    mk({
      platform: 'chotot',
      id: 'c1',
      priceVnd: 15_000_000,
      condition: 'used',
      isOfficial: false,
    }),
  ];

  const { kept, droppedCount } = filterAccessoryNoise(mixed, {
    query: 'iPhone 15',
    minPrice: 5_000_000,
  });
  assert.equal(droppedCount, 1);
  assert.equal(kept.length, 3);

  const rel = mergeAndRankListings(kept, 'relevance');
  assert.deepEqual(
    rel.map((x) => x.platform),
    ['shopee', 'lazada', 'chotot'],
  );

  const asc = mergeAndRankListings(kept, 'price_asc');
  assert.equal(asc[0].platform, 'chotot');

  const rendered = formatMultiPlatformResults(
    'iPhone 15',
    asc,
    [
      { platform: 'chotot', status: 'ok', count: 1 },
      { platform: 'lazada', status: 'ok', count: 1 },
      { platform: 'shopee', status: 'degraded', count: 0, note: 'Not signed in' },
    ],
    ['Filtered out 1 accessory item.'],
  );
  assert.ok(rendered.includes('✅ **Chợ Tốt**: 1 items'));
  assert.ok(rendered.includes('⚠️ **Shopee**: 0 items — Not signed in'));
  assert.ok(rendered.includes('[Chợ Tốt] [Used]'));
});

test('MCP Server registration: all Shopee + Chợ Tốt + Lazada + Research tools register cleanly', async () => {
  const server = new McpServer({ name: 'vn-shopping-mcp', version: '0.4.0' });
  registerSearchTools(server);
  registerDiscoverTools(server);
  registerProductTools(server);
  registerVariantTools(server);
  registerReviewTools(server);
  registerShopTools(server);
  registerFlashSaleTools(server);
  registerStatusTools(server);
  registerChototTools(server);
  registerLazadaTools(server);
  registerResearchTools(server);

  const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test-client', version: '1.0.0' });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

  try {
    const listed = await client.listTools();
    const names = new Set(listed.tools.map((t) => t.name));

    for (const expected of [
      'search_products',
      'get_product_detail',
      'compare_products',
      'chotot_search',
      'chotot_get_listing',
      'chotot_analyze_prices',
      'lazada_search',
      'lazada_get_product',
      'lazada_get_reviews',
      'vn_search_all',
      'vn_analyze_price',
      'tiktok_get_product',
      'web_extract_lightpanda',
    ]) {
      assert.ok(names.has(expected), `missing tool ${expected}`);
    }

    const vnSearchTool = listed.tools.find((t) => t.name === 'vn_search_all');
    assert.equal(vnSearchTool?.annotations?.readOnlyHint, true);

    // Calling tiktok_get_product without credentials returns clear unconfigured notice (not crash).
    const prevChocode = process.env.CHOCODE_API_KEY;
    const prevApify = process.env.APIFY_TOKEN;
    const prevLp = process.env.LIGHTPANDA_CDP_URL;
    delete process.env.CHOCODE_API_KEY;
    delete process.env.APIFY_TOKEN;
    delete process.env.LIGHTPANDA_CDP_URL;
    try {
      const firstText = (content: unknown): string =>
        Array.isArray(content) && content[0] && typeof content[0] === 'object'
          ? String((content[0] as { text?: unknown }).text ?? '')
          : '';

      const ttRes = await client.callTool({
        name: 'tiktok_get_product',
        arguments: { product: '1729554646471512584' },
      });
      assert.notEqual(ttRes.isError, true);
      assert.ok(firstText(ttRes.content).includes('unconfigured'));

      const lpRes = await client.callTool({
        name: 'web_extract_lightpanda',
        arguments: { url: 'https://cellphones.com.vn' },
      });
      assert.equal(lpRes.isError, true);
      assert.ok(firstText(lpRes.content).includes('LIGHTPANDA_CDP_URL'));
    } finally {
      if (prevChocode !== undefined) process.env.CHOCODE_API_KEY = prevChocode;
      if (prevApify !== undefined) process.env.APIFY_TOKEN = prevApify;
      if (prevLp !== undefined) process.env.LIGHTPANDA_CDP_URL = prevLp;
    }
  } finally {
    await Promise.all([client.close(), server.close()]);
  }
});
