# Hướng dẫn VN Shopping Research MCP (`shopee.vn` + Lazada VN + Chợ Tốt + TikTok Shop + Lightpanda)

Server MCP này fork từ [`bintangtimurlangit/shopee-mcp`](https://github.com/bintangtimurlangit/shopee-mcp), chuyển toàn bộ engine trình duyệt sang **100% mã nguồn mở & miễn phí** (**Apostate** + **Patchright**, không cần license key hay gói trả phí), và mở rộng cho thị trường Việt Nam.

---

## 1. Có chạy hoàn toàn bằng Lightpanda được không?

**Câu trả lời ngắn:** **Không dùng Lightpanda thay trình duyệt chính cho Shopee được**, nhưng **dùng kết hợp (Hybrid)** cho các tác vụ còn lại thì rất hiệu quả:

1. **Tại sao Shopee VN phải chạy Apostate / Chrome (headed):**
   - Shopee khóa `/api/v4/*` bằng chữ ký động (`x-sap-sec`, `af-ac-enc-dat`, `error 90309999`) và yêu cầu tài khoản đã đăng nhập.
   - Lightpanda không có cửa sổ GUI để đăng nhập Shopee (OTP/captcha), thiếu rendering surface (Canvas/WebGL/font enumeration), và gửi header nhận diện Lightpanda (`User-Agent`, `Sec-Ch-Ua`).
   - **Apostate** (`@heretic-tech/apostate`, GPL-3.0, 153 C++ stealth patches, build công khai trên GitHub Actions, **miễn phí 100% không key**) + **Patchright** giải quyết triệt để việc này. Ngoài ra bạn có thể đặt `SHOPEE_BROWSER=chrome` để chạy thẳng bằng Google Chrome có sẵn trên máy (0 MB tải thêm).
2. **Lightpanda phát huy tối đa ở đâu trong MCP này (`LIGHTPANDA_CDP_URL`):**
   - Tool `web_extract_lightpanda`: đọc nhanh các trang bán lẻ / review VN render bằng JS (CellphoneS, Thế Giới Di Động, FPT Shop, Tinh Tế, Websosanh...) chỉ tốn ~14MB/trang.
   - Fallback cho **Lazada VN** (`LAZADA_FETCH_MODE=auto` hoặc `lightpanda`) khi HTTP trực tiếp gặp challenge.
   - Thử nghiệm đọc PDP TikTok Shop (`tiktok_get_product`).

---

## 2. Kiến trúc từng sàn

| Sàn                 | Cơ chế                                                          | Cần đăng nhập / API Key?                                         | Tools chính                                                                                                                                   |
| ------------------- | --------------------------------------------------------------- | ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| **Shopee VN**       | Apostate Chromium (GPL-3.0, free 100%) hoặc Chrome + Patchright | Đăng nhập Shopee 1 lần                                           | `search_products`, `get_product_detail`, `get_product_reviews`, `compare_products`, `get_product_variants`, `get_shop_info`, `get_flash_sale` |
| **Chợ Tốt**         | HTTP REST (`gateway.chotot.com`) + lọc OR-search + IQR outlier  | Không                                                            | `chotot_search`, `chotot_get_listing`, `chotot_analyze_prices`                                                                                |
| **Lazada VN**       | HTTP / MTOP signed + fallback Lightpanda CDP                    | Không (tùy chọn Lightpanda)                                      | `lazada_search`, `lazada_get_product`, `lazada_get_reviews`                                                                                   |
| **TikTok Shop VN**  | Adapter pluggable                                               | `CHOCODE_API_KEY` hoặc `APIFY_TOKEN` (hoặc `LIGHTPANDA_CDP_URL`) | `tiktok_get_product`                                                                                                                          |
| **Đa sàn & Web VN** | Tổng hợp song song (partial degradation) + Lightpanda CDP       | Tùy sàn bật                                                      | `vn_search_all`, `vn_analyze_price`, `web_extract_lightpanda`                                                                                 |

---

## 3. Cài đặt & Build từ source (100% Free)

```bash
cd vn-shopping-mcp
npm install
npm run build

# Tải Apostate Chromium (100% free open-source, không cần license key)
node build/cli.js install

# Đăng nhập Shopee VN 1 lần (lưu session tại ~/.shopee-mcp/chrome-profile)
node build/cli.js login
```

> **Hoặc dùng Google Chrome có sẵn trên máy (không cần chạy `install`):** thêm `"SHOPEE_BROWSER": "chrome"` vào `env`.

Kiểm tra môi trường trước khi chạy:

```bash
node build/cli.js doctor
```

---

## 4. Chạy Lightpanda (tùy chọn nhưng rất nên bật cho `web_extract_lightpanda` & Lazada fallback)

### Cách A: Docker

```bash
docker run -d --name lightpanda -p 9222:9222 lightpanda/browser:nightly
```

### Cách B: Binary trực tiếp (Linux / macOS / WSL2)

```bash
# Sau khi tải binary lightpanda từ GitHub releases (lightpanda-io/browser):
lightpanda serve --host 127.0.0.1 --port 9222
```

Sau đó thêm biến môi trường:

```env
LIGHTPANDA_CDP_URL=ws://127.0.0.1:9222
```

---

## 5. Cấu hình vào MCP Client

### Claude Desktop / Cursor (`claude_desktop_config.json` hoặc `~/.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "vn-shopping": {
      "command": "node",
      "args": ["/ĐƯỜNG/DẪN/TỚI/vn-shopping-mcp/build/cli.js"],
      "env": {
        "SHOPEE_DOMAIN": "shopee.vn",
        "SHOPEE_BROWSER": "apostate",
        "SHOPEE_ACCOUNT_TOOLS": "off",
        "LIGHTPANDA_CDP_URL": "ws://127.0.0.1:9222"
      }
    }
  }
}
```

> **Gợi ý an toàn:** Nếu chỉ dùng agent để **research & tư vấn mua hàng**, nên đặt `"SHOPEE_ACCOUNT_TOOLS": "off"` để ẩn hoàn toàn các tool giỏ hàng/like/follow.

### Claude Code

```bash
claude mcp add --transport stdio \
  --env SHOPEE_DOMAIN=shopee.vn \
  --env SHOPEE_BROWSER=apostate \
  --env LIGHTPANDA_CDP_URL=ws://127.0.0.1:9222 \
  vn-shopping -- node /ĐƯỜNG/DẪN/TỚI/vn-shopping-mcp/build/cli.js
```

---

## 6. Biến môi trường bổ sung cho TikTok Shop VN (tùy chọn)

- **ChoCode API Hub (dev VN, có free tier & VietQR):**
  ```env
  CHOCODE_API_KEY=your_chocode_key
  ```
- **Apify Actor:**
  ```env
  APIFY_TOKEN=apify_api_...
  ```
