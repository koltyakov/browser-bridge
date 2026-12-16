const products = [
  { name: 'edge', brand: 'Microsoft Edge', token: /\bEdg\//u },
  { name: 'opera', brand: 'Opera', token: /\b(?:OPR\/|Opera\b)/u },
  { name: 'brave', brand: 'Brave', token: /\bBrave\b/u },
  { name: 'arc', brand: 'Arc', token: /\bArc\//u },
  { name: 'vivaldi', brand: 'Vivaldi', token: /\bVivaldi\//u },
] as const;

type BrowserName = (typeof products)[number]['name'] | 'chrome' | 'unknown';
type Brands = readonly { brand: string }[];

type BrowserNavigator = {
  userAgent?: string;
  userAgentData?: { brands: Brands };
  brave?: { isBrave?: () => Promise<boolean> };
};

/** Specific product markers outrank Chrome compatibility signals. Conflicting
 * product markers cannot reliably identify a browser for native routing. */
export function detectBrowserName(
  userAgent = globalThis.navigator?.userAgent ?? '',
  brands: Brands = []
): BrowserName {
  const matches = products.filter(
    (product) =>
      product.token.test(userAgent) || brands.some(({ brand }) => brand === product.brand)
  );
  if (matches.length > 1) return 'unknown';
  if (matches.length === 1) return matches[0].name;

  // Chrome/ and Chromium/ identify the engine family only. A browser masking
  // itself as Google Chrome (including its brand) is indistinguishable here.
  return brands.some(({ brand }) => brand === 'Google Chrome') ? 'chrome' : 'unknown';
}

/** Brave deliberately uses Chrome's UA. Its API is also exposed on WorkerNavigator. */
export async function getBrowserName(
  navigator: BrowserNavigator = globalThis.navigator
): Promise<BrowserName> {
  try {
    if ((await navigator?.brave?.isBrave?.()) === true) return 'brave';
  } catch {
    // A failed optional signal must not prevent the native identity handshake.
  }
  let brands: Brands | undefined;
  try {
    brands = navigator?.userAgentData?.brands;
  } catch {
    // Client Hints may be unavailable even when a product UA token is present.
  }
  return detectBrowserName(navigator?.userAgent ?? '', brands);
}

/** Format both local detection results and names reported by other profiles. */
export function formatBrowserName(name: string | null): string | null {
  if (!name || name === 'unknown') return null;
  return name[0].toUpperCase() + name.slice(1);
}

export async function getBrowserDisplayName(
  navigator: BrowserNavigator = globalThis.navigator
): Promise<string | null> {
  return formatBrowserName(await getBrowserName(navigator));
}
