export type ApiErrorKind = 'unauthorized' | 'forbidden' | 'validation' | 'server' | 'network' | 'http';

/** Plain, structured-clone friendly error shape (sent across chrome.runtime messages). */
export interface ApiErrorInfo {
  kind: ApiErrorKind;
  status: number | null;
  message: string;
  fieldErrors: Record<string, string[]>;
}

export class ApiError extends Error {
  readonly kind: ApiErrorKind;
  readonly status: number | null;
  readonly fieldErrors: Record<string, string[]>;

  constructor(info: ApiErrorInfo) {
    super(info.message);
    this.name = 'ApiError';
    this.kind = info.kind;
    this.status = info.status;
    this.fieldErrors = info.fieldErrors;
  }

  toInfo(): ApiErrorInfo {
    return { kind: this.kind, status: this.status, message: this.message, fieldErrors: this.fieldErrors };
  }
}

export function isApiErrorInfo(v: unknown): v is ApiErrorInfo {
  return !!v && typeof v === 'object' && 'kind' in v && 'fieldErrors' in v;
}

/** Converts anything thrown into ApiErrorInfo. */
export function toErrorInfo(err: unknown): ApiErrorInfo {
  if (err instanceof ApiError) return err.toInfo();
  if (isApiErrorInfo(err)) return err;
  const message = err instanceof Error ? err.message : String(err);
  return { kind: 'http', status: null, message, fieldErrors: {} };
}

/** Flattens `{name: {en: [..]}}` and `{errors: {...}}` wrappers into dotted keys (`name.en`), like the dashboard's flattenErrors. */
function normalizeErrorBag(bag: unknown, prefix = '', out: Record<string, string[]> = {}): Record<string, string[]> {
  if (!bag || typeof bag !== 'object' || Array.isArray(bag)) return out;
  for (const [field, val] of Object.entries(bag as Record<string, unknown>)) {
    const key = field === 'errors' && !prefix ? '' : prefix ? `${prefix}.${field}` : field;
    if (Array.isArray(val)) {
      const k = key || '_';
      out[k] = [...(out[k] ?? []), ...val.map((v) => (typeof v === 'string' ? v : JSON.stringify(v)))];
    } else if (typeof val === 'string') out[key || '_'] = [...(out[key || '_'] ?? []), val];
    else if (val && typeof val === 'object') normalizeErrorBag(val, key, out);
  }
  return out;
}

/** 422 errors can live in `errors`, `payload.errors` or `payload.data.errors`. Merge all of them. */
export function extractFieldErrors(body: unknown): Record<string, string[]> {
  if (!body || typeof body !== 'object') return {};
  const b = body as Record<string, any>;
  return {
    ...normalizeErrorBag(b.payload?.data?.errors),
    ...normalizeErrorBag(b.payload?.errors),
    ...normalizeErrorBag(b.errors),
  };
}

export function kindForStatus(status: number): ApiErrorKind {
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'forbidden';
  if (status === 422) return 'validation';
  if (status >= 500) return 'server';
  return 'http';
}

/**
 * Field errors for one form field. Matches exact key and nested keys
 * (e.g. "name" matches "name.en"; "media" matches "media.0.file_path").
 */
export function errorsFor(fieldErrors: Record<string, string[]> | undefined, field: string): string[] {
  if (!fieldErrors) return [];
  const out: string[] = [];
  for (const [k, v] of Object.entries(fieldErrors)) {
    if (k === field || k.startsWith(field + '.')) out.push(...v);
  }
  return out;
}
