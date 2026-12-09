// Test-only: never import from app code.

// The app tsconfig carries no node types; vitest runs under node.
declare const process: { env: Record<string, string | undefined> };

/** Runs `fn` with the process time zone switched to `zone`; fails loudly when the switch is not honoured. */
export function withTz<T>(zone: string, fn: () => T): T {
  const before = process.env.TZ;
  process.env.TZ = zone;
  try {
    const live = new Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (live !== zone) throw new Error(`TZ switch to ${zone} not honoured (still ${live})`);
    return fn();
  } finally {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  }
}
