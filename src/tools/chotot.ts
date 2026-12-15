import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  analyzeChototPrices,
  formatVnd,
  getChototListing,
  searchChotot,
} from '../platforms/chotot.js';
import { truncate } from '../utils/format.js';
import { READ_ONLY, limitArg, tool } from './shared.js';

const LISTING_TYPES = ['sale', 'rent', 'wanted_buy', 'wanted_rent'] as const;
const SORTS = ['newest', 'price_asc', 'price_desc'] as const;

export const chototSearchShape = {
  total: z.number(),
  totalSaturated: z.boolean(),
  warnings: z.array(z.string()),
  results: z.array(
    z.object({
      listId: z.string(),
      subject: z.string(),
      priceVnd: z.number().nullable(),
      condition: z.string().nullable(),
      region: z.string().nullable(),
      area: z.string().nullable(),
      sellerName: z.string().nullable(),
      isShop: z.boolean(),
      url: z.string(),
    }),
  ),
};

export function registerChototTools(server: McpServer): void {
  tool(
    server,
    'chotot_search',
    {
      description:
        'Search second-hand and classifieds listings on Chợ Tốt (chotot.com) without needing a login or browser. ' +
        'Supports region (hcm, hn, danang, ...), category (phone, laptop, motorbike, car, property, ...), VND price range, ' +
        'and client-side all-token intersection (`matchAll=true`, recommended because Chợ Tốt gateway OR-matches words). ' +
        'Note: Chợ Tốt prices are seller asking prices; use minPrice to exclude cheap accessories/cases.',
      inputSchema: {
        query: z
          .string()
          .min(1)
          .describe('Search keywords, e.g. "iphone 13 128gb", "macbook air m1"'),
        category: z
          .string()
          .optional()
          .describe(
            'Category name or numeric ID: phone, laptop, tablet, desktop, camera, electronics, motorbike, car, property, furniture, fashion',
          ),
        region: z
          .string()
          .optional()
          .describe(
            'Province/city or numeric region_v2 code: hcm, hn, danang, binhduong, dongnai, haiphong, cantho',
          ),
        minPrice: z
          .number()
          .min(0)
          .optional()
          .describe(
            'Minimum price in VND (recommended when sorting price_asc to skip cases/accessories, e.g. 2000000)',
          ),
        maxPrice: z.number().min(0).optional().describe('Maximum price in VND'),
        listingType: z
          .enum(LISTING_TYPES)
          .optional()
          .describe(
            'Filter by listing type: sale, rent, wanted_buy, wanted_rent (important for property/vehicles)',
          ),
        matchAll: z
          .boolean()
          .default(true)
          .describe(
            'Keep only listings containing every query token (default: true; counters Chợ Tốt OR search)',
          ),
        sort: z
          .enum(SORTS)
          .default('newest')
          .describe('Client-side sort order: newest, price_asc, price_desc (default: newest)'),
        limit: limitArg(50, 15, 'listings'),
      },
      outputSchema: chototSearchShape,
      annotations: READ_ONLY,
    },
    async (args) => {
      const res = await searchChotot(args);
      const totalLabel = res.totalSaturated ? '≥10.000' : String(res.total);
      const lines: string[] = [
        `🏷 **Chợ Tốt Search** for "${args.query}"`,
        `📊 Upstream total: ${totalLabel} | Showing ${res.ads.length} (from ${res.fetchedCount} fetched)`,
      ];
      if (res.warnings.length > 0) {
        lines.push(...res.warnings.map((w) => `⚠️ ${w}`));
      }
      lines.push('');

      if (res.ads.length === 0) {
        lines.push(
          'No matching Chợ Tốt listings found. Try loosening `minPrice`, `region`, or `matchAll=false`.',
        );
      } else {
        res.ads.forEach((ad, idx) => {
          const priceLabel =
            ad.priceVnd !== null ? formatVnd(ad.priceVnd) : (ad.priceString ?? 'Thỏa thuận');
          const loc = [ad.area, ad.region].filter(Boolean).join(', ') || 'VN';
          const cond = ad.condition ? ` | 📦 ${ad.condition}` : '';
          const seller = ad.sellerName ? ` | 👤 ${ad.sellerName}${ad.isShop ? ' [Shop]' : ''}` : '';
          const date = ad.date ? ` | 🕒 ${ad.date}` : '';
          lines.push(
            `${idx + 1}. **${ad.subject}**`,
            `   💰 ${priceLabel}${cond} | 📍 ${loc}${seller}${date}`,
            `   🆔 \`${ad.listId}\` | 🔗 ${ad.url}`,
          );
        });
      }

      return {
        text: lines.join('\n'),
        data: {
          total: res.total,
          totalSaturated: res.totalSaturated,
          warnings: res.warnings,
          results: res.ads.map((a) => ({
            listId: a.listId,
            subject: a.subject,
            priceVnd: a.priceVnd,
            condition: a.condition,
            region: a.region,
            area: a.area,
            sellerName: a.sellerName,
            isShop: a.isShop,
            url: a.url,
          })),
        },
      };
    },
  );

  tool(
    server,
    'chotot_get_listing',
    {
      description:
        'Get full details of a single Chợ Tốt listing by numeric listId or URL: description, specs, ' +
        'condition, location, seller profile/rating, images, and asking price.',
      inputSchema: {
        listing: z
          .string()
          .min(1)
          .describe('Chợ Tốt numeric listId (e.g. "134381902") or full listing URL'),
      },
      annotations: READ_ONLY,
    },
    async ({ listing }) => {
      const ad = await getChototListing(listing);
      const priceLabel =
        ad.priceVnd !== null ? formatVnd(ad.priceVnd) : (ad.priceString ?? 'Thỏa thuận');
      const loc = [ad.area, ad.region].filter(Boolean).join(', ') || 'VN';
      const lines: string[] = [
        `🏷 **${ad.subject}**`,
        '',
        `💰 **Asking Price:** ${priceLabel} *(asking price, not final sold price)*`,
        ad.condition ? `📦 **Condition:** ${ad.condition}` : '',
        ad.categoryName ? `🗂 **Category:** ${ad.categoryName}` : '',
        `📍 **Location:** ${loc}`,
        ad.date ? `🕒 **Posted:** ${ad.date}` : '',
        `👤 **Seller:** ${ad.sellerName ?? 'N/A'}${ad.isShop ? ' [Cửa hàng / Đối tác]' : ' [Cá nhân]'}` +
          (ad.ratingAvg ? ` · ⭐ ${ad.ratingAvg.toFixed(1)} (${ad.ratingCount ?? 0})` : ''),
        `🆔 List ID: \`${ad.listId}\``,
      ].filter(Boolean);

      if (ad.params.length > 0) {
        lines.push('', '🧾 **Specs / Attributes:**');
        for (const p of ad.params.slice(0, 15)) {
          lines.push(`  • ${p.label}: ${p.value}`);
        }
      }

      if (ad.body) {
        lines.push('', '📝 **Description:**', truncate(ad.body.replace(/\n+/g, ' ').trim(), 700));
      }
      if (ad.images.length > 0) {
        lines.push('', `🖼 **Images (${ad.images.length}):** ${ad.images.slice(0, 3).join(' , ')}`);
      }
      lines.push('', `🔗 ${ad.url}`);
      return lines.join('\n');
    },
  );

  tool(
    server,
    'chotot_analyze_prices',
    {
      description:
        'Analyze asking-price distribution on Chợ Tốt across up to 100 comparable listings (IQR outlier removal). ' +
        'Returns Min, P25, Median, P75, Max, Mean, and optionally evaluates a candidate `priceCheck` VND value.',
      inputSchema: {
        query: z.string().min(1).describe('Product query to benchmark, e.g. "iphone 13 128gb"'),
        category: z.string().optional().describe('Optional category name or numeric code'),
        region: z.string().optional().describe('Optional region name or numeric code'),
        minPrice: z
          .number()
          .min(0)
          .optional()
          .describe('Price floor in VND to exclude unrelated accessories (strongly recommended)'),
        maxPrice: z.number().min(0).optional().describe('Price ceiling in VND'),
        listingType: z
          .enum(LISTING_TYPES)
          .optional()
          .describe('sale, rent, wanted_buy, wanted_rent'),
        matchAll: z
          .boolean()
          .default(true)
          .describe('Keep only listings matching every query token (default: true)'),
        priceCheck: z
          .number()
          .positive()
          .optional()
          .describe('Optional asking price in VND to benchmark against the market distribution'),
      },
      annotations: READ_ONLY,
    },
    async (args) => {
      const res = await analyzeChototPrices(args);
      const lines: string[] = [
        `📈 **Chợ Tốt Asking-Price Analysis** for "${args.query}"`,
        `📊 Sampled ${res.matchedCount} matching listings (out of ${res.fetchedCount} fetched)`,
      ];
      lines.push(...res.warnings.map((w) => `⚠️ ${w}`), '');

      if (!res.stats) {
        lines.push('Not enough priced listings found to compute statistics.');
        return lines.join('\n');
      }

      const s = res.stats;
      lines.push(
        `• **Sample after IQR outlier trim:** ${s.sampleSize} (${s.outliersRemoved} outliers removed)`,
        `• **Min:** ${formatVnd(s.min)}`,
        `• **P25 (Lower quartile):** ${formatVnd(s.p25)}`,
        `• **Median (P50):** ${formatVnd(s.median)}`,
        `• **P75 (Upper quartile):** ${formatVnd(s.p75)}`,
        `• **Max:** ${formatVnd(s.max)}`,
        `• **Mean:** ${formatVnd(s.mean)}`,
        `• **Typical asking range (P25–P75):** ${formatVnd(s.p25)} – ${formatVnd(s.p75)}`,
      );
      if (s.priceCheck) {
        lines.push(
          '',
          `🎯 **Price Check (${formatVnd(s.priceCheck.targetPrice)}):** ${s.priceCheck.summary}`,
        );
      }
      return lines.join('\n');
    },
  );
}
