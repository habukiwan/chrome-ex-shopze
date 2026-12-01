import type { ApiClient, Envelope } from './client';
import { ApiError } from './errors';

/** Only non-sensitive user fields are ever kept. */
export interface SafeUser {
  id: number | string | null;
  name: string | null;
  email: string | null;
  phone: string | null;
}

export interface Session {
  token: string;
  user: SafeUser;
  type: string | null;
  storeId: number | string | null;
  hashedStoreId: string | null;
  savedAt: string;
}

export interface PendingOtp {
  login: string;
  otpType: 'sms' | 'email' | null;
  at: string;
}

export type LoginOutcome = { kind: 'session'; session: Session } | { kind: 'otp'; otpType: 'sms' | 'email' | null };

export function sanitizeUser(raw: unknown): SafeUser {
  const u = (raw && typeof raw === 'object' ? raw : {}) as Record<string, any>;
  const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
  const name =
    str(u.name) ?? ([str(u.first_name), str(u.last_name)].filter(Boolean).join(' ') || null);
  return {
    id: typeof u.id === 'number' || typeof u.id === 'string' ? u.id : null,
    name,
    email: str(u.email),
    phone: str(u.phone) ?? str(u.mobile),
  };
}

/**
 * Extracts a session from login / verify-otp data.
 * Supports the object form { token, user, type, store_id, hashed_store_id }
 * and the password-only array form [user, token].
 */
export function sessionFromData(data: unknown, now = new Date()): Session | null {
  if (Array.isArray(data)) {
    const token = data.find((x) => typeof x === 'string' && x.length > 0) as string | undefined;
    const tokenObj = data.find((x) => x && typeof x === 'object' && typeof (x as any).token === 'string') as any;
    const user = data.find((x) => x && typeof x === 'object' && !('token' in (x as any)) && ('id' in (x as any) || 'email' in (x as any)));
    const tk = token ?? tokenObj?.token;
    if (!tk) return null;
    const u: any = user ?? {};
    return {
      token: tk,
      user: sanitizeUser(u),
      type: tokenObj?.type ?? u.type ?? null,
      storeId: tokenObj?.store_id ?? u.store_id ?? null,
      hashedStoreId: tokenObj?.hashed_store_id ?? u.hashed_store_id ?? null,
      savedAt: now.toISOString(),
    };
  }
  if (data && typeof data === 'object') {
    const d = data as Record<string, any>;
    const token = typeof d.token === 'string' ? d.token : typeof d.access_token === 'string' ? d.access_token : null;
    if (!token) return null;
    return {
      token,
      user: sanitizeUser(d.user),
      type: d.type ?? null,
      storeId: d.store_id ?? d.user?.store_id ?? null,
      hashedStoreId: d.hashed_store_id ?? null,
      savedAt: now.toISOString(),
    };
  }
  return null;
}

export function parseLoginResponse(env: Envelope): LoginOutcome {
  const data: any = env.payload?.data;
  if (data && !Array.isArray(data) && data.otp_required === true) {
    return { kind: 'otp', otpType: data.otp_type === 'sms' || data.otp_type === 'email' ? data.otp_type : null };
  }
  const session = sessionFromData(data);
  if (!session) {
    throw new ApiError({ kind: 'http', status: null, message: 'Login response did not contain a token', fieldErrors: {} });
  }
  return { kind: 'session', session };
}

/** "An OTP was already sent" style errors mean: go to the OTP screen. */
export function isOtpAlreadySentError(err: unknown): boolean {
  if (!(err instanceof ApiError)) return false;
  const texts = [err.message, ...Object.values(err.fieldErrors).flat()].join(' ').toLowerCase();
  const mentionsOtp = /\botp\b|verification code|one[- ]time|رمز|التحقق/.test(texts);
  const alreadySent = /already|been sent|was sent|sent|أرسل|إرسال|مسبق/.test(texts);
  return mentionsOtp && alreadySent;
}

export async function login(client: ApiClient, loginId: string, password: string): Promise<LoginOutcome> {
  try {
    const env = await client.post('/api/merchant/login', { login: loginId, password }, { auth: false });
    return parseLoginResponse(env);
  } catch (e) {
    if (isOtpAlreadySentError(e)) return { kind: 'otp', otpType: null };
    throw e;
  }
}

export async function verifyOtp(client: ApiClient, loginId: string, otp: string): Promise<Session> {
  const env = await client.post('/api/merchant/login/verify-otp', { login: loginId, otp }, { auth: false });
  const outcome = parseLoginResponse(env);
  if (outcome.kind !== 'session') {
    throw new ApiError({ kind: 'http', status: null, message: 'OTP verification did not return a token', fieldErrors: {} });
  }
  return outcome.session;
}

export async function resendOtp(client: ApiClient, loginId: string): Promise<string> {
  const env = await client.post('/api/merchant/login/resend-otp', { login: loginId }, { auth: false });
  return env.message ?? '';
}

export async function fetchMe(client: ApiClient): Promise<SafeUser> {
  const env = await client.get('/api/merchant/me');
  const d: any = env.payload?.data ?? env.payload;
  return sanitizeUser(d?.user ?? d);
}
