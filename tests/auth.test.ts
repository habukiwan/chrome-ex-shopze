import { describe, it, expect } from 'vitest';
import { fakeFetch, ok } from './helpers';
import { createBackground } from '../src/background/handlers';
import { Store, memoryKV } from '../src/shared/storage';
import { sessionFromData, sanitizeUser } from '../src/shared/api/auth';

const USER = { id: 7, name: 'Hassan', email: 'm@x.com', phone: '0500', password: 'secret', remember_token: 'rt', otp_secret: 'zzz' };

function setup(routes: Parameters<typeof fakeFetch>[0]) {
  const kv = memoryKV();
  const { fetch, calls } = fakeFetch(routes);
  const bg = createBackground({ store: new Store(kv), fetch, now: () => new Date('2026-12-01T00:00:00Z') });
  const call = async (type: string, req: unknown = {}): Promise<any> => bg.handle({ type, req });
  return { kv, calls, call };
}

describe('login without OTP', () => {
  it('stores token and only safe user fields (object form)', async () => {
    const { kv, call, calls } = setup([
      { method: 'POST', match: '/api/merchant/login', respond: () => ok({ token: 'T1', user: USER, type: 'merchant', store_id: 3, hashed_store_id: 'h3' }) },
    ]);
    const r: any = await call('auth/login', { login: ' m@x.com ', password: 'pw' });
    expect(r.ok).toBe(true);
    expect(calls[0].body).toEqual({ login: 'm@x.com', password: 'pw' });
    expect(calls[0].headers.Authorization).toBeUndefined();
    const s: any = kv.dump().session;
    expect(s.token).toBe('T1');
    expect(s.storeId).toBe(3);
    expect(s.hashedStoreId).toBe('h3');
    expect(s.user).toEqual({ id: 7, name: 'Hassan', email: 'm@x.com', phone: '0500' });
    const raw = JSON.stringify(kv.dump());
    expect(raw).not.toContain('secret');
    expect(raw).not.toContain('"pw"');
    expect(raw).not.toContain('remember_token');
    expect(raw).not.toContain('password');
  });

  it('handles the [user, token] array form', async () => {
    const { kv, call } = setup([{ method: 'POST', match: '/api/merchant/login', respond: () => ok([USER, 'T2']) }]);
    await call('auth/login', { login: 'm@x.com', password: 'pw' });
    expect((kv.dump().session as any).token).toBe('T2');
    expect((kv.dump().session as any).user.name).toBe('Hassan');
  });
});

describe('login with OTP', () => {
  it('stores pending OTP, verifies and creates a session', async () => {
    const { kv, call, calls } = setup([
      { method: 'POST', match: '/api/merchant/login', respond: () => ok({ otp_required: true, otp_type: 'sms' }) },
      { method: 'POST', match: '/api/merchant/login/verify-otp', respond: () => ok({ token: 'T3', user: USER }) },
    ]);
    const r1: any = await call('auth/login', { login: '0500', password: 'pw' });
    expect(r1.data.session).toBeNull();
    expect(r1.data.pendingOtp).toMatchObject({ login: '0500', otpType: 'sms' });
    // Popup closed and reopened: state survives in storage.
    const r2: any = await call('auth/state');
    expect(r2.data.pendingOtp.login).toBe('0500');

    const r3: any = await call('auth/verifyOtp', { otp: '12345' });
    expect(calls[1].body).toEqual({ login: '0500', otp: '12345' });
    expect(r3.data.session.token).toBe('T3');
    expect(kv.dump().pendingOtp).toBeUndefined();
  });

  it('resend uses the pending login', async () => {
    const { call, calls } = setup([
      { method: 'POST', match: '/api/merchant/login', respond: () => ok({ otp_required: true, otp_type: 'email' }) },
      { method: 'POST', match: '/api/merchant/login/resend-otp', respond: () => ({ json: { success: true, message: 'sent', payload: {} } }) },
    ]);
    await call('auth/login', { login: 'm@x.com', password: 'pw' });
    const r: any = await call('auth/resendOtp');
    expect(r.data.message).toBe('sent');
    expect(calls[1].body).toEqual({ login: 'm@x.com' });
  });

  it('"OTP already sent" error goes to the OTP screen', async () => {
    const { call } = setup([
      { method: 'POST', match: '/api/merchant/login', respond: () => ({ status: 422, json: { success: false, message: 'An OTP has already been sent. Please wait.' } }) },
    ]);
    const r: any = await call('auth/login', { login: 'm@x.com', password: 'pw' });
    expect(r.ok).toBe(true);
    expect(r.data.pendingOtp.login).toBe('m@x.com');
  });

  it('wrong OTP returns field errors and keeps pending state', async () => {
    const { call } = setup([
      { method: 'POST', match: '/api/merchant/login', respond: () => ok({ otp_required: true, otp_type: 'sms' }) },
      { method: 'POST', match: '/api/merchant/login/verify-otp', respond: () => ({ status: 422, json: { message: 'Invalid', errors: { otp: ['Invalid code'] } } }) },
    ]);
    await call('auth/login', { login: '0500', password: 'pw' });
    const r: any = await call('auth/verifyOtp', { otp: '00000' });
    expect(r.ok).toBe(false);
    expect(r.error.fieldErrors.otp).toEqual(['Invalid code']);
    expect((await call('auth/state') as any).data.pendingOtp.login).toBe('0500');
  });
});

describe('session lifecycle', () => {
  it('401 clears the session and flags it expired; logout clears without flag', async () => {
    const { kv, call } = setup([
      { method: 'POST', match: '/api/merchant/login', respond: () => ok({ token: 'T', user: USER }) },
      { method: 'GET', match: '/api/merchant/me', respond: () => ({ status: 401, json: { message: 'Unauthenticated.' } }) },
    ]);
    await call('auth/login', { login: 'a', password: 'b' });
    const r: any = await call('auth/me');
    expect(r.error.kind).toBe('unauthorized');
    expect(kv.dump().session).toBeUndefined();
    expect((await call('auth/state') as any).data.expired).toBe(true);

    await call('auth/login', { login: 'a', password: 'b' });
    expect((await call('auth/state') as any).data.expired).toBe(false);
    await call('auth/logout');
    const st: any = (await call('auth/state')).data;
    expect(st.session).toBeNull();
    expect(st.expired).toBe(false);
  });
});

describe('helpers', () => {
  it('sanitizeUser drops sensitive fields', () => {
    expect(Object.keys(sanitizeUser(USER)).sort()).toEqual(['email', 'id', 'name', 'phone']);
  });
  it('sessionFromData returns null without a token', () => {
    expect(sessionFromData({ user: USER })).toBeNull();
    expect(sessionFromData([USER])).toBeNull();
  });
});
