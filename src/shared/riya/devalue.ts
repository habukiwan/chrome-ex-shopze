/**
 * Decodes Nuxt 3's `__NUXT_DATA__` payload (devalue "flattened" format).
 * The payload is an array; index 0 is the root. Numbers inside objects/arrays are
 * indices into the payload. Arrays whose first item is a string are typed values
 * (Reactive, Ref, Date, Set, Map, ...).
 */
const UNDEFINED = -1;
const HOLE = -2;
const NAN = -3;
const POSITIVE_INFINITY = -4;
const NEGATIVE_INFINITY = -5;
const NEGATIVE_ZERO = -6;

const WRAPPERS = new Set(['Reactive', 'ShallowReactive', 'Ref', 'ShallowRef', 'EmptyRef', 'EmptyShallowRef', 'Object']);

export function unflatten(payload: unknown[]): unknown {
  const cache = new Map<number, unknown>();

  function hydrate(index: number): unknown {
    if (index === UNDEFINED || index === HOLE) return undefined;
    if (index === NAN) return NaN;
    if (index === POSITIVE_INFINITY) return Infinity;
    if (index === NEGATIVE_INFINITY) return -Infinity;
    if (index === NEGATIVE_ZERO) return -0;
    if (cache.has(index)) return cache.get(index);

    const value = payload[index];
    if (!value || typeof value !== 'object') {
      cache.set(index, value);
      return value;
    }

    if (Array.isArray(value)) {
      if (typeof value[0] === 'string') {
        const tag = value[0];
        if (WRAPPERS.has(tag)) {
          if (tag.startsWith('Empty')) return undefined;
          const v = hydrate(value[1] as number);
          cache.set(index, v);
          return v;
        }
        switch (tag) {
          case 'Date':
            return new Date(value[1] as string);
          case 'Set': {
            const s = new Set();
            cache.set(index, s);
            for (let i = 1; i < value.length; i++) s.add(hydrate(value[i] as number));
            return s;
          }
          case 'Map': {
            const m = new Map();
            cache.set(index, m);
            for (let i = 1; i < value.length; i += 2) m.set(hydrate(value[i] as number), hydrate(value[i + 1] as number));
            return m;
          }
          case 'RegExp':
            return new RegExp(value[1] as string, value[2] as string);
          case 'null': {
            const o = Object.create(null);
            cache.set(index, o);
            for (let i = 1; i < value.length; i += 2) o[value[i] as string] = hydrate(value[i + 1] as number);
            return o;
          }
          case 'BigInt':
            return value[1];
          default:
            // Unknown custom reducer: pass through its first argument.
            return value.length > 1 ? hydrate(value[1] as number) : undefined;
        }
      }
      const arr: unknown[] = new Array(value.length);
      cache.set(index, arr);
      for (let i = 0; i < value.length; i++) {
        const n = value[i] as number;
        if (n !== HOLE) arr[i] = hydrate(n);
      }
      return arr;
    }

    const obj: Record<string, unknown> = {};
    cache.set(index, obj);
    for (const [k, n] of Object.entries(value as Record<string, number>)) obj[k] = hydrate(n);
    return obj;
  }

  return hydrate(0);
}
