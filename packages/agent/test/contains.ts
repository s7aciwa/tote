/**
 * Type-level search: true when U appears anywhere inside T: object properties, array and
 * tuple elements, union members, Map keys and values, Set elements and the value of a
 * Promise or other thenable. Functions are the only exclusion: their parameters and
 * return values are not searched.
 */
type Search<T, U> = T extends U
  ? true
  : T extends PromiseLike<infer E>
    ? Search<E, U>
    : T extends ReadonlyMap<infer K, infer V>
      ? Search<K, U> | Search<V, U>
      : T extends ReadonlySet<infer E>
        ? Search<E, U>
        : T extends (...args: never[]) => unknown
          ? false
          : T extends readonly (infer E)[]
            ? Search<E, U>
            : T extends object
              ? { [K in keyof T]-?: Search<T[K], U> }[keyof T]
              : false;

/** Collapses the per-member results of Search into one boolean. */
export type Contains<T, U> = true extends Search<T, U> ? true : false;
