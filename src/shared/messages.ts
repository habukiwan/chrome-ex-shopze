import type { ApiErrorInfo } from './api/errors';
import type { Session, PendingOtp, SafeUser } from './api/auth';
import type {
  InventoryForm,
  LoadedProduct,
  LookupKind,
  LookupOption,
  PriceForm,
  ProductDetailsForm,
  ProductListQuery,
  UploadResult,
} from './api/products';
import type { ListMeta } from './api/client';
import type { AttributeInfo, OptionInfo } from './api/variants';
import type { ScrapedProduct } from './riya/parse';
import type { ImportAssign, ImportEdits, ImportRecord, ImportSettings } from './riya/sync';
import type { Lang } from './config';

export interface AuthState {
  session: Session | null;
  pendingOtp: PendingOtp | null;
  expired: boolean;
  lang: Lang;
}

/** Request → response map for every message handled by the background service worker. */
export interface MessageMap {
  'auth/state': { req: {}; res: AuthState };
  'auth/login': { req: { login: string; password: string }; res: AuthState };
  'auth/verifyOtp': { req: { otp: string }; res: AuthState };
  'auth/resendOtp': { req: {}; res: { message: string } };
  'auth/cancelOtp': { req: {}; res: AuthState };
  'auth/logout': { req: {}; res: AuthState };
  'auth/me': { req: {}; res: SafeUser };
  'settings/setLang': { req: { lang: Lang }; res: AuthState };
  'ui/openApp': { req: { hash?: string }; res: {} };

  'products/list': { req: { query: ProductListQuery }; res: { items: any[]; meta: ListMeta } };
  'products/load': { req: { id: number }; res: LoadedProduct };
  'products/create': { req: { details: ProductDetailsForm }; res: { id: number } };
  'products/updateDetails': { req: { id: number; details: ProductDetailsForm }; res: {} };
  'products/updatePrice': { req: { id: number; price: PriceForm }; res: {} };
  'products/updateInventory': { req: { id: number; inventory: InventoryForm; hasVariants: boolean }; res: {} };
  'files/upload': { req: { name: string; type: string; base64: string }; res: UploadResult };
  'lookups/load': { req: { kind: LookupKind }; res: LookupOption[] };
  'attributes/list': { req: {}; res: AttributeInfo[] };
  'attributes/options': { req: { attributeId: number }; res: OptionInfo[] };

  'imports/save': { req: { products: ScrapedProduct[] }; res: { saved: number; total: number } };
  'imports/list': { req: {}; res: Record<string, ImportRecord> };
  'imports/remove': { req: { skus: string[] }; res: {} };
  /** Bulk-set fields on many products. `set` values apply; keys in `clear` go back to the default. */
  'imports/assign': { req: { skus: string[]; set: ImportAssign; clear?: (keyof ImportAssign)[] }; res: Record<string, ImportRecord> };
  /** Save manual edits for one product (null = reset to Riya data). Assignments can be saved at the same time. */
  'imports/edit': { req: { sku: string; edits: ImportEdits | null; assign?: ImportAssign | null }; res: Record<string, ImportRecord> };
  'imports/sync': { req: { skus: string[] }; res: Record<string, ImportRecord> };
  'imports/settings/get': { req: {}; res: ImportSettings };
  'imports/settings/set': { req: { settings: ImportSettings }; res: ImportSettings };
}

export type MessageType = keyof MessageMap;

export interface Envelope<T extends MessageType = MessageType> {
  type: T;
  req: MessageMap[T]['req'];
}

export type Reply<T> = { ok: true; data: T } | { ok: false; error: ApiErrorInfo };

export class MessageError extends Error {
  constructor(public readonly info: ApiErrorInfo) {
    super(info.message);
  }
}

/** UI / content-script side: send a typed message to the background and unwrap the reply. */
export async function send<T extends MessageType>(type: T, req: MessageMap[T]['req']): Promise<MessageMap[T]['res']> {
  let reply: Reply<MessageMap[T]['res']> | undefined;
  try {
    reply = await chrome.runtime.sendMessage({ type, req } satisfies Envelope<T>);
  } catch (e) {
    throw new MessageError({ kind: 'network', status: null, message: e instanceof Error ? e.message : String(e), fieldErrors: {} });
  }
  if (!reply) throw new MessageError({ kind: 'network', status: null, message: 'No response from extension', fieldErrors: {} });
  if (!reply.ok) throw new MessageError(reply.error);
  return reply.data;
}
