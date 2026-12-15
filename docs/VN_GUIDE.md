# Hướng dẫn VN Shopping Research MCP (`shopee.vn` + Lazada VN + Chợ Tốt + TikTok Shop + Lightpanda)

Server MCP này fork từ [`bintangtimurlangit/shopee-mcp`](https://github.com/bintangtimurlangit/shopee-mcp) và mở rộng thành bộ công cụ research & tư vấn mua hàng cho thị trường Việt Nam.

---

## 1. Có chạy hoàn toàn bằng Lightpanda được không?

**Câu trả lời ngắn:** **Không dùng Lightpanda thay CloakBrowser cho Shopee được**, nhưng **dùng kết hợp (Hybrid)** cho các tác vụ còn lại thì rất hiệu quả:

1. **Tại sao Shopee VN phải chạy CloakBrowser (headed):**
   - Shopee khóa `/api/v4/*` bằng chữ ký động (`x-sap-sec`, `af-ac-enc-dat`, `error 90309999`) và yêu cầu tài khoản đã đăng nhập.
   - Lightpanda không có cửa sổ GUI để đăng nhập Shopee (OTP/captcha), thiếu rendering surface (Canvas/WebGL/font enumeration), và gửi header nhận diện Lightpanda (`User-Agent`, `Sec-Ch-Ua`). Tác giả Lightpanda cũng xác nhận vượt anti-bot không phải mục tiêu của Lightpanda.
2. **Lightpanda phát huy tối đa ở đâu trong MCP này (`LIGHTPANDA_CDP_URL`):**
   - Tool `web_extract_lightpanda`: đọc nhanh các trang bán lẻ / review VN render bằng JS (CellphoneS, Thế Giới Di Động, FPT Shop, Tinh Tế, Websosanh...) chỉ tốn ~14MB/trang.
   - Fallback cho **Lazada VN** (`LAZADA_FETCH_MODE=auto` hoặc `lightpanda`) khi HTTP trực tiếp gặp challenge.
   - Thử nghiệm đọc PDP TikTok Shop (`tiktok_get_product`).

---

## 2. Kiến trúc từng sàn

| Sàn                 | Cơ chế                                                         | Cần đăng nhập / API Key?                                         | Tools chính                                                                                                                                   |
| ------------------- | -------------------------------------------------------------- | ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| **Shopee VN**       | CloakBrowser (headed, persistent session)                      | Đăng nhập Shopee 1 lần                                           | `search_products`, `get_product_detail`, `get_product_reviews`, `compare_products`, `get_product_variants`, `get_shop_info`, `get_flash_sale` |
| **Chợ Tốt**         | HTTP REST (`gateway.chotot.com`) + lọc OR-search + IQR outlier | Không                                                            | `chotot_search`, `chotot_get_listing`, `chotot_analyze_prices`                                                                                |
| **Lazada VN**       | HTTP / MTOP signed + fallback Lightpanda CDP                   | Không (tùy chọn Lightpanda)                                      | `lazada_search`, `lazada_get_product`, `lazada_get_reviews`                                                                                   |
| **TikTok Shop VN**  | Adapter pluggable                                              | `CHOCODE_API_KEY` hoặc `APIFY_TOKEN` (hoặc `LIGHTPANDA_CDP_URL`) | `tiktok_get_product`                                                                                                                          |
| **Đa sàn & Web VN** | Tổng hợp song song (partial degradation) + Lightpanda CDP      | Tùy sàn bật                                                      | `vn_search_all`, `vn_analyze_price`, `web_extract_lightpanda`                                                                                 |

---

## 3. Cài đặt & Build từ source

```bash
cd /home/antigravity/vn-shopping-mcp
npm install
npm run build

# Tải CloakBrowser cho Shopee (chạy trên máy có màn hình / desktop session)
node build/cli.js install

# Đăng nhập Shopee VN 1 lần (lưu session tại ~/.shopee-mcp/chrome-profile)
node build/cli.js login
```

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
