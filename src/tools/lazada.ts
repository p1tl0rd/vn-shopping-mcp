import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { formatVnd } from '../platforms/chotot.js';
import { getLazadaProductVN, getLazadaReviewsVN, searchLazadaVN } from '../platforms/lazada.js';
import { truncate } from '../utils/format.js';
import { READ_ONLY, limitArg, tool } from './shared.js';

export const lazadaSearchShape = {
  query: z.string(),
  page: z.number(),
  via: z.enum(['http', 'lightpanda']),
  totalEstimated: z.number().nullable(),
  results: z.array(
    z.object({
      itemId: z.string(),
      name: z.string(),
      priceVnd: z.number().nullable(),
      originalPriceVnd: z.number().nullable(),
      rating: z.number().nullable(),
      reviewCount: z.number().nullable(),
      soldText: z.string().nullable(),
      sellerName: z.string().nullable(),
      location: z.string().nullable(),
      isLazMall: z.boolean(),
      url: z.string(),
    }),
  ),
};

export function registerLazadaTools(server: McpServer): void {
  tool(
    server,
    'lazada_search',
    {
      description:
        'Search products on Lazada Vietnam (lazada.vn). Returns price, original price, discount, rating, ' +
        'reviews, units sold, LazMall badge, seller name, location, and URL. Uses fast HTTP first and ' +
        'falls back to Lightpanda CDP when LIGHTPANDA_CDP_URL is configured.',
      inputSchema: {
        query: z
          .string()
          .min(1)
          .describe('Search keywords, e.g. "tai nghe bluetooth", "laptop văn phòng"'),
        page: z.number().int().min(1).default(1).describe('Page number (default: 1)'),
        sort: z
          .enum(['popularity', 'price_asc', 'price_desc'])
          .default('popularity')
          .describe('Sort order (default: popularity)'),
        minPrice: z.number().min(0).optional().describe('Minimum price in VND'),
        maxPrice: z.number().min(0).optional().describe('Maximum price in VND'),
        minRating: z.number().int().min(1).max(5).optional().describe('Minimum star rating (1-5)'),
        limit: limitArg(40, 15, 'products'),
      },
      outputSchema: lazadaSearchShape,
      annotations: READ_ONLY,
    },
    async ({ query, page, sort, minPrice, maxPrice, minRating, limit }) => {
      const res = await searchLazadaVN({ query, page, sort, minPrice, maxPrice, minRating });
      const shown = res.items.slice(0, limit);
      const lines: string[] = [
        `🛍 **Lazada VN Search** for "${query}" (via ${res.via})`,
        `📊 ${res.totalEstimated !== null ? `~${res.totalEstimated.toLocaleString('vi-VN')} total results | ` : ''}Page ${page} | Showing ${shown.length}`,
        '',
      ];

      if (shown.length === 0) {
        lines.push('No Lazada VN products matched this query.');
      } else {
        shown.forEach((it, idx) => {
          const priceStr = it.priceVnd !== null ? formatVnd(it.priceVnd) : 'N/A';
          const origStr =
            it.originalPriceVnd !== null &&
            it.priceVnd !== null &&
            it.originalPriceVnd > it.priceVnd
              ? ` ~~${formatVnd(it.originalPriceVnd)}~~`
              : '';
          const discStr = it.discount ? ` (${it.discount})` : '';
          const ratingStr = it.rating ? `⭐ ${it.rating.toFixed(1)}` : '⭐ N/A';
          const revStr = it.reviewCount !== null ? ` (${it.reviewCount})` : '';
          const soldStr = it.soldText ? ` | 📦 ${it.soldText}` : '';
          const mallBadge = it.isLazMall ? ' [LazMall]' : '';
          lines.push(
            `${idx + 1}. **${it.name}**`,
            `   💰 ${priceStr}${origStr}${discStr}`,
            `   ${ratingStr}${revStr}${soldStr} | 🏪 ${it.sellerName ?? 'N/A'}${mallBadge} | 📍 ${it.location ?? 'VN'} | 🆔 \`${it.itemId}\``,
            `   🔗 ${it.url}`,
          );
        });
      }

      return {
        text: lines.join('\n'),
        data: {
          query: res.query,
          page: res.page,
          via: res.via,
          totalEstimated: res.totalEstimated,
          results: shown.map((it) => ({
            itemId: it.itemId,
            name: it.name,
            priceVnd: it.priceVnd,
            originalPriceVnd: it.originalPriceVnd,
            rating: it.rating,
            reviewCount: it.reviewCount,
            soldText: it.soldText,
            sellerName: it.sellerName,
            location: it.location,
            isLazMall: it.isLazMall,
            url: it.url,
          })),
        },
      };
    },
  );

  tool(
    server,
    'lazada_get_product',
    {
      description:
        'Get detailed product information from Lazada VN by item ID or product URL: variants/SKUs with stock & price, ' +
        'specifications, seller positive rating, LazMall status, delivery estimates, and warranties.',
      inputSchema: {
        product: z
          .string()
          .min(1)
          .describe(
            'Lazada VN numeric itemId (e.g. "3544945444") or full product URL (...-i<id>.html)',
          ),
      },
      annotations: READ_ONLY,
    },
    async ({ product }) => {
      const p = await getLazadaProductVN(product);
      const priceStr = p.priceVnd !== null ? formatVnd(p.priceVnd) : 'N/A';
      const origStr =
        p.originalPriceVnd !== null && p.priceVnd !== null && p.originalPriceVnd > p.priceVnd
          ? ` ~~${formatVnd(p.originalPriceVnd)}~~`
          : '';
      const discStr = p.discountPercent !== null ? ` (-${p.discountPercent}%)` : '';

      const lines: string[] = [
        `🛍 **${p.name}**${p.isLazMall ? ' [LazMall]' : ''} *(via ${p.via})*`,
        '',
        `💰 **Price:** ${priceStr}${origStr}${discStr}`,
        `⭐ **Rating:** ${p.rating !== null ? p.rating.toFixed(1) : 'N/A'}` +
          (p.reviewCount !== null ? ` (${p.reviewCount.toLocaleString('vi-VN')} reviews)` : ''),
        p.brand ? `🏷 **Brand:** ${p.brand}` : '',
        p.categoryPath.length > 0 ? `🗂 **Category:** ${p.categoryPath.join(' › ')}` : '',
        `📦 **Stock:** ${p.inStock === true ? 'In stock' : p.inStock === false ? 'Out of stock' : 'Unknown'}` +
          (p.stockText ? ` (${p.stockText})` : ''),
        p.sellerName
          ? `🏪 **Seller:** ${p.sellerName}` +
            (p.sellerPositivePercent !== null ? ` (${p.sellerPositivePercent}% positive)` : '')
          : '',
        p.deliverySummary || p.estimatedDelivery
          ? `🚚 **Delivery:** ${[p.deliverySummary, p.estimatedDelivery].filter(Boolean).join(' · ')}`
          : '',
        p.warranties.length > 0 ? `🛡 **Warranty / Service:** ${p.warranties.join(', ')}` : '',
        `🆔 Item ID: \`${p.itemId}\``,
      ].filter(Boolean);

      const specEntries = Object.entries(p.specifications);
      if (specEntries.length > 0) {
        lines.push('', '🧾 **Specifications:**');
        for (const [k, v] of specEntries.slice(0, 15)) {
          lines.push(`  • ${k}: ${v}`);
        }
      }

      if (p.variants.length > 0) {
        lines.push('', `🎚 **Variants (${p.variants.length} SKUs):**`);
        for (const v of p.variants.slice(0, 12)) {
          const optText = Object.entries(v.options)
            .map(([k, val]) => `${k}: ${val}`)
            .join(', ');
          const vPrice = v.priceVnd !== null ? formatVnd(v.priceVnd) : 'N/A';
          const stockFlag = v.inStock === false ? 'Out of stock' : 'In stock';
          lines.push(`  • ${optText || v.skuId} — ${vPrice} (${stockFlag})`);
        }
      }

      lines.push('', `🔗 ${p.url}`);
      return lines.join('\n');
    },
  );

  tool(
    server,
    'lazada_get_reviews',
    {
      description:
        'Read buyer reviews for a Lazada VN product, with optional star filter (1-5) and sort order ' +
        '(relevance, recent, media). Useful for checking negative 1-3 star reviews and real buyer feedback.',
      inputSchema: {
        product: z.string().min(1).describe('Lazada VN numeric itemId or full product URL'),
        rating: z
          .number()
          .int()
          .min(1)
          .max(5)
          .optional()
          .describe('Filter by exact star rating (1-5); omit for all ratings'),
        sort: z
          .enum(['relevance', 'recent', 'media'])
          .default('relevance')
          .describe('Sort reviews by relevance, recent, or media (photos/videos)'),
        page: z.number().int().min(1).default(1).describe('Review page number (default: 1)'),
        limit: limitArg(20, 10, 'reviews'),
      },
      annotations: READ_ONLY,
    },
    async ({ product, rating, sort, page, limit }) => {
      const res = await getLazadaReviewsVN(product, { page, pageSize: limit, rating, sort });
      const lines: string[] = [
        `💬 **Lazada VN Reviews**${res.itemTitle ? ` for "${res.itemTitle}"` : ''} (\`${res.itemId}\`)`,
      ];
      if (res.averageRating !== null) {
        lines.push(
          `⭐ Average: ${res.averageRating.toFixed(1)} | Ratings: ${res.ratingCount ?? '?'} | Reviews: ${res.reviewCount ?? '?'}`,
        );
      }
      if (res.histogram) {
        const hist = [5, 4, 3, 2, 1]
          .map((s) => `${s}★ ${res.histogram?.[String(s)] ?? 0}`)
          .join(' · ');
        lines.push(`📊 ${hist}`);
      }
      lines.push(
        `🔎 Filter: ${rating ? `${rating}★` : 'all'} | Sort: ${sort} | Page ${res.page}`,
        '',
      );

      if (res.reviews.length === 0) {
        lines.push('No reviews found for this filter.');
      } else {
        res.reviews.slice(0, limit).forEach((r, idx) => {
          const stars =
            r.rating !== null ? '★'.repeat(r.rating) + '☆'.repeat(5 - r.rating) : '☆☆☆☆☆';
          const meta = [
            stars,
            r.author,
            r.postedAt ?? '',
            r.variant ? `variant: ${r.variant}` : '',
            r.hasMedia ? '📷 media' : '',
            r.verifiedPurchase ? '✅ verified' : '',
          ].filter(Boolean);
          lines.push(`${idx + 1}. ${meta.join(' | ')}`);
          lines.push(`   ${truncate(r.content.replace(/\s+/g, ' ').trim(), 350)}`);
          if (r.reply)
            lines.push(`   ↳ Seller: ${truncate(r.reply.replace(/\s+/g, ' ').trim(), 200)}`);
          if (idx < res.reviews.length - 1) lines.push('');
        });
      }

      return lines.join('\n');
    },
  );
}
