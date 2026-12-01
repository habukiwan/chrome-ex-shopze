# Manual test checklist

Before you start, run `npm run build`, load `dist/` unpacked, and have a staging merchant account.

## Login
- [ ] Popup shows the login form. Wrong password shows the error under **Email or phone** (staging returns `payload.errors.login`).
- [ ] Correct credentials on an account **without OTP** → signed in, and the popup shows your name.
- [ ] `chrome://extensions` → service worker → Application → Storage: `session` holds only `token`, `user {id,name,email,phone}`, `type`, `storeId`, `hashedStoreId`. There is **no password** and **no remember_token**.
- [ ] Switch to **العربية**: layout becomes RTL, and the content-script box on Riya follows the language.

## OTP
- [ ] Account **with OTP**: after the password you see "Enter the verification code" with SMS/email text.
- [ ] Close the popup and open it again: you are still on the OTP screen.
- [ ] Wrong code: the error shows under **Code**.
- [ ] **Resend code** shows "A new code was sent."
- [ ] Log in again while a code is still valid ("OTP already sent"): you go straight to the OTP screen.
- [ ] A correct code signs you in.
- [ ] **Back** cancels the OTP and returns to the password form.

## Riya grab
- [ ] Open a Riya product page (e.g. `/ar/product/...`). The Shopsze box shows **Save this product**. Click it: "Saved 1 product(s)".
- [ ] Click again: the total does not grow (same SKU).
- [ ] Open a category page (e.g. `/ar/shop/category/men`): **Save all on this page** shows progress "Reading products i/24…", then the saved count.
- [ ] Navigate inside Riya without reloading: the button label switches between product and listing correctly.
- [ ] Importer → **Riya imports** lists the products with SKU, EN/AR name (per UI language), price, old price, stock and image.

## Create draft (from Riya)
- [ ] With no category chosen, **Send** shows "Choose at least one category first."
- [ ] Choose a category, keep **Draft**, send one product: the status goes **Sending… → Sent**, with a Shopsze ID.
- [ ] In the Shopsze dashboard the product has the EN/AR names, the descriptions, all images, the price and compare price, the SKU, the barcode and the stock.

## Upload image (form)
- [ ] **New product** → **Upload images** (jpg/png/webp under 5 MB): a preview appears, and the first image is **Main**.
- [ ] Upload a file over 5 MB or a wrong type: the server error is shown.
- [ ] **Make main**, ↑/↓ and **Remove** work.

## Set price and stock
- [ ] Fill names (EN + AR), descriptions, a category, an image, price 10, compare price 12, SKU, stock 5 → **Save draft**. The product is created and the page switches to edit mode.
- [ ] Leave weight empty: the request sends `weight: null`, not 0 (Network tab of the app page's service worker).
- [ ] Set compare price **lower** than price → **Save draft**. The product is created, then "…saving price failed" with the error under **Compare-at price**. Fix it → **Retry remaining steps**. Only the price and inventory calls run again (no second create).

## Publish
- [ ] **Publish** on an existing draft → status becomes published in the list.
- [ ] Riya imports with **Published** selected → the new product is published.

## Edit
- [ ] **Products** → **Edit** a product: all fields load (both languages, categories, collections, media, HS code, status).
- [ ] Change only the price and save: in Shopsze, name, categories, collections and media are unchanged.
- [ ] Open a product with variants: a note appears and the price/stock sections are hidden.
- [ ] Open a digital (non-physical) product: a read-only notice appears and fields are disabled.
- [ ] Riya imports → **Update on Shopsze** for a sent product: name, description, price and stock update. Collections and media stay the same.

## 422 error
- [ ] Save a new product with an empty Arabic name: a client message asks for both languages.
- [ ] Trigger a server 422 (e.g. an invalid category) and confirm the message appears under that field.

## Expired session
- [ ] In storage, change `session.token` to garbage, then open **Products**: you are logged out, and the login shows "Your session expired".
- [ ] Riya imports while expired: sending stops after the first 401, and the login screen appears.

## Network / server errors
- [ ] Go offline (DevTools → Network → Offline) and load **Products**: "Could not reach the server." with **Retry**.
- [ ] Offline during a create: nothing is retried automatically.
