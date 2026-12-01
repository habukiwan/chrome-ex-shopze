# Shopsze Product Importer (Chrome extension, Manifest V3)

Grab products from **Riya** (`uat-new.riya.com.sa`), keep them in the extension keyed by **SKU**, and send them to your **Shopsze** store (staging API). It also includes a full product list and a create/edit form for Shopsze physical products.

## What it does

### 1. Grab from Riya
Open any Riya page. A small **Shopsze** box appears in the corner.

- **Product page** → **Save this product**.
- **Category / brand / search page** → **Save all on this page**. This saves every product card, then opens each product page in the background (about 0.4 s apart) to read the full data.

For each product the extension reads, from Riya's own page data (`__NUXT_DATA__`):

| Riya | Saved as | Sent to Shopsze as |
|---|---|---|
| `sku` (e.g. `BY-88449154`) | unique key | `sku` (create + inventory) |
| `name_en` / `name_ar` (title) | name | `name: { en, ar }` |
| `desc_en` / `desc_ar` (HTML) | description | `description: { en, ar }` (HTML kept) |
| plain text of the description, cut to 250 chars | — | `short_description: { en, ar }` |
| `final_selling_price` | price | `PUT /price` → `price` |
| `old_price` (only if higher than the price) | compare price | `compare_at_price` |
| main image + gallery (original URLs) | images | uploaded via `/api/files/upload`, sent as `media[]` |
| first size barcode | barcode | inventory `barcode` |
| sum of per-size stock | stock | inventory `total_stock` |

Saving the same SKU again updates the stored product. It never creates a duplicate. If the product was already sent, it is marked "changed on Riya".

### 2. Send to Shopsze
Open the importer (popup → **Open Riya imports**):

1. Choose the **Shopsze categories** for new products. `category_ids` is required by Shopsze, and Riya's categories don't map to Shopsze's automatically.
2. Choose **Draft** or **Published**.
3. Select products and click **Send selected to Shopsze**, or click **Send** on one row.

Each product goes through these steps: upload images → `POST /api/merchant/products/physical` → `PUT /{id}/price` → `PUT /{id}/inventory`.

- The Shopsze ID is saved the moment the product is created. If price or inventory fails, the row shows **Created, step failed** with the server's error. **Retry** continues from that step. It never creates the product twice and never re-uploads images.
- Sending a product that is already on Shopsze **updates** it. The extension loads the Shopsze product, replaces name and descriptions with Riya's, and keeps its existing categories, collections, media, HS code and inventory fields. It then updates price and stock.
- Nothing is ever retried automatically.

### 3. Shopsze products
- **Products**: list with search, status, sort, stock status, price range and category filters, plus paging.
- **New product / Edit**: physical products only. Covers EN/AR fields, categories, collections, brand, HS code, shipping types, image upload (with main image and order), price, and inventory. **Save draft** and **Publish**.
  - Products that are not physical are shown read-only.
  - Products with variants: price and stock are not edited at product level.
  - If a name or description comes back as a plain string, the product is loaded in both languages before you can save.

### Login
Log in with email or phone and password. OTP (SMS or email) is supported, including **Resend**. The pending OTP survives closing the popup. Only the token and basic user info (id, name, email, phone) are stored. On a 401 the session is cleared and the login shows "session expired".

## Install & build

Requires Node 18+.

```bash
npm install
npm run build      # type-check + build into dist/
npm test           # unit tests (vitest)
```

## Load in Chrome ("Load unpacked")

1. `npm run build`
2. Open `chrome://extensions`.
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and choose the **`dist`** folder.
5. Pin "Shopsze Product Importer" and click it to log in.

After changing code, run `npm run build` again and click the reload icon on the extension card. Reload any open Riya tabs too.

## Configuration
- API base URL: `src/shared/config.ts` → `API_BASE_URL` (`https://app.dev-v2.shopsze.com`).
- Riya hosts: `RIYA_HOSTS` in the same file **and** `content_scripts.matches` in `public/manifest.json`.

## Permissions
- `storage`: session, language, and saved Riya products.
- `host_permissions: https://app.dev-v2.shopsze.com/*`: the Shopsze API.
- Content script on the Riya domains only. It reads the page you are on and fetches Riya product pages from the same site.
- Riya images are downloaded by the background worker. Riya's image storage sends `Access-Control-Allow-Origin: *`, so no extra permission is needed.

No remote code. HTTPS only. Tokens and passwords are never logged.

## Project structure

```
public/manifest.json            MV3 manifest
popup.html, app.html            entry pages
src/shared/config.ts            base URL and Riya hosts
src/shared/api/client.ts        the single API client (headers, errors, list parsing)
src/shared/api/errors.ts        401/403/422/5xx/network error model
src/shared/api/auth.ts          login, OTP, session sanitizing
src/shared/api/products.ts      product payload builders + endpoints + lookups
src/shared/riya/devalue.ts      decoder for Nuxt's __NUXT_DATA__
src/shared/riya/parse.ts        Riya page → ScrapedProduct (keyed by SKU)
src/shared/riya/sync.ts         Riya → Shopsze step-by-step sync
src/shared/storage.ts           chrome.storage wrapper (serialized writes)
src/shared/messages.ts          typed messages UI ↔ background
src/background/                 service worker: all API calls run here
src/content/riya.ts             floating "Save" box on Riya pages
src/popup/                      login / OTP / quick actions
src/app/                        full-tab app: Riya imports, product list, product form
src/ui/                         i18n (EN/AR + RTL), shared Vue pieces, styles
tests/                          vitest tests + real Riya HTML fixtures
docs/manual-test-checklist.md
```

## Same rules as the merchant dashboard (shopsze-storefront-v2)
- Lookups use the same requests as the dashboard's `productLookups.ts`. Categories: all of them. Brands, HS codes and collections: `status=true`. Everything is loaded 200 per page. Disabled and deleted items are hidden. Collections are limited to `collection_type === 'manual'`.
- A new product is always **created as draft**. Then price and inventory are saved. Publishing is a final `PUT /products/{id}` with `status: published`.
- **Publish rule:** the product needs a price, and weight, length, width and height must all be above 0 (products with variants are exempt). Riya has no weight or size, so set them with **Set weight & size** in the importer, in bulk or per product. Until then, products are sent as draft with a warning.
- Editing reads brand, HS code, categories and collections from the product's relations, dropping deleted ones. Media URLs are turned back into relative `file_path`s. `out_of_stock_reallocate` defaults to true and `show_low_stock` comes from the default variant.

## Simple vs alternative (variants)
Sending follows the dashboard's `handleSaveAll` order. Each request starts only after the previous one succeeded:

1. Upload all images (`/api/files/upload`).
2. `POST /products/physical` as draft, with `inner_product_type`.
3. `PUT /products/{id}/price`.
4. `PUT /products/{id}/inventory`.
5. **Alternative only:** `POST /products/{id}/variants` with one variant per Riya size.
6. Publish (`PUT /products/{id}`, `status: published`), if publishing was requested and allowed.

- **Simple:** the Riya product has 0 or 1 size.
- **Alternative:** it has more than one size. You can override this per product in **Edit**.
- **Each variant** is built like the dashboard's `buildVariantCreatePayload`:
  - `name`: "Colour - Size"
  - `sku`: `<SKU>-<SIZE>`
  - `price`: the regular price (Riya's old price)
  - `sale_price`: the price after discount
  - `quantity` and `barcode`: from that size on Riya
  - `warehouse_id`: from Send settings, or the first warehouse
  - `attributes`: Size, plus Colour. An existing option is matched by name and sent as `option_id`. Otherwise the text is sent as `option` and the API creates the option.
- The size and colour attributes are detected from the store's attributes (key or name, `is_color`), or chosen in Send settings.
- Re-sending matches existing variants by SKU and includes their `id`, so the API updates them instead of creating duplicates.

## Known decisions
- Riya products have colour and size options. Version 1 sends them as **one simple product**: stock is the total across sizes, and the barcode is the first size's barcode. Variants are not created.
- `short_description` is generated from the Riya description, because Riya has no separate short description.
- When updating, fields the Shopsze product response does not include (for example `brand_id` and `shipping_service_types`) are left out of the `PUT`, so the server keeps its current values instead of having them wiped.
