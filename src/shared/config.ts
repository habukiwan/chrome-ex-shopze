/** Single source of truth for the Shopsze environment. Every API path already starts with /api. */
export const API_BASE_URL = 'https://app.dev-v2.shopsze.com';

/** Riya storefront hosts the content script runs on (must match manifest content_scripts.matches). */
export const RIYA_HOSTS = ['uat-new.riya.com.sa', 'riya.com.sa', 'www.riya.com.sa'];

/** Delay between product-page fetches when grabbing a whole Riya listing page (be polite to the site). */
export const RIYA_FETCH_DELAY_MS = 400;

/** Max length used when deriving a short description from a Riya description. */
export const SHORT_DESCRIPTION_MAX = 250;

export type Lang = 'en' | 'ar';
