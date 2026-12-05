/**
 * Normalizes a site base path so it always starts and ends with "/".
 * Examples: undefined -> "/", "/" -> "/", "/tote" -> "/tote/", "/tote/" -> "/tote/".
 */
export function normalizeBase(raw?: string): string {
  const trimmed = (raw ?? "").trim();
  if (trimmed.length === 0 || trimmed === "/") {
    return "/";
  }
  const withLeading = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  return withLeading.endsWith("/") ? withLeading : `${withLeading}/`;
}

/**
 * Returns the active site base path from Astro's `import.meta.env.BASE_URL`
 * (falling back to `process.env.SITE_BASE` or "/").
 */
export function getSiteBase(): string {
  const fromEnv: unknown = import.meta.env.BASE_URL;
  if (typeof fromEnv === "string" && fromEnv.trim().length > 0) {
    return normalizeBase(fromEnv);
  }
  return normalizeBase(process.env["SITE_BASE"]);
}

/**
 * Prefixes an internal site path (such as "/docs/" or "/assets/system.css") with the
 * active base path (such as "/tote/"). Leaves "#" fragments and already-prefixed paths unchanged.
 */
export function withBase(pathname: string, base: string = getSiteBase()): string {
  const normalizedBase = normalizeBase(base);
  if (pathname.startsWith("#")) {
    return pathname;
  }
  if (normalizedBase === "/") {
    return pathname.startsWith("/") ? pathname : `/${pathname}`;
  }
  if (pathname === normalizedBase || pathname.startsWith(normalizedBase)) {
    return pathname;
  }
  const cleanPath = pathname.startsWith("/") ? pathname.slice(1) : pathname;
  return `${normalizedBase}${cleanPath}`;
}
