import { MessageError } from '../shared/messages';
import type { ApiErrorInfo } from '../shared/api/errors';
import { t } from './i18n';

export function infoOf(e: unknown): ApiErrorInfo {
  if (e instanceof MessageError) return e.info;
  return { kind: 'http', status: null, message: e instanceof Error ? e.message : String(e), fieldErrors: {} };
}

/** User-facing text for an error. 422 field errors are shown under fields separately. */
export function describeError(info: ApiErrorInfo): string {
  switch (info.kind) {
    case 'unauthorized':
      return t('sessionExpired');
    case 'forbidden':
      return t('noPermission');
    case 'network':
      return t('networkError');
    case 'server':
      return `${t('serverError')} ${info.message ?? ''}`.trim();
    case 'validation':
      return Object.keys(info.fieldErrors).length ? t('fixErrors') : info.message;
    default:
      return info.message;
  }
}

export function canRetry(info: ApiErrorInfo): boolean {
  return info.kind === 'network' || info.kind === 'server';
}
