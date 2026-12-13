/**
 * Tells a tab that was left open across a deploy that the site now serves a newer board.
 *
 * The board is one island, and the page names its code by a content-hashed URL
 * (`<astro-island component-url="/_astro/BoardApp.<hash>.js">`). That URL in this document,
 * against the one in a freshly fetched copy of the same page, answers the only question that
 * matters: does the host serve other board code than this tab runs? The API's version is not
 * the signal: the API deploys before the site, an older site can be deployed again, and a
 * build without sync has no API.
 */

/** The host is asked for the page at most this often, counted from page load. */
export const CHECK_INTERVAL_MS = 5 * 60_000;

const FETCH_TIMEOUT_MS = 20_000;

export interface UpdateCheckDeps {
  /** The board URL of this document; null (no built island) never checks. */
  running: string | null;
  /** The board URL the host serves now; null when the page it answers has none. */
  served: () => Promise<string | null>;
  now: () => number;
}

/**
 * Returns the check to run when the tab wakes. It resolves true once, the first time the host
 * serves another board than `running`, and never asks again after that. A page without the
 * board (a captive portal) is false and is asked again after the interval. A host out of reach
 * is false and does not use up the interval: a laptop wakes before its network does, and the
 * next wake (or the browser coming back online) asks again.
 */
export function createUpdateCheck(deps: UpdateCheckDeps): () => Promise<boolean> {
  let found = false;
  let lastCheckAt = deps.now();
  return async () => {
    if (found || deps.running === null) return false;
    const now = deps.now();
    // The distance, not the difference: a device clock set back must not silence the check.
    if (Math.abs(now - lastCheckAt) < CHECK_INTERVAL_MS) return false;
    // Before the wait: the wake events arrive together, and only the first one asks.
    const before = lastCheckAt;
    lastCheckAt = now;
    let served: string | null;
    try {
      served = await deps.served();
    } catch {
      lastCheckAt = before;
      return false;
    }
    if (found || served === null || served === deps.running) return false;
    found = true;
    return true;
  };
}

/** The URL of the board's code in a page; null when the page has no built island. */
export function boardUrlOf(root: ParentNode): string | null {
  return root.querySelector("astro-island[component-url]")?.getAttribute("component-url") ?? null;
}

/** Reads this page again from the host, past every cache, and returns its board URL. */
export async function servedBoardUrl(): Promise<string | null> {
  const res = await fetch(window.location.pathname, {
    cache: "no-store",
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) return null;
  return boardUrlOf(new DOMParser().parseFromString(await res.text(), "text/html"));
}

/** The one way the board loads the newest build: the notices and the toast all call this. */
export const reloadPage = (): void => window.location.reload();
