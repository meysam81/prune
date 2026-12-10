import type { Operator } from "./build-env";

/** Who runs this build (`PUBLIC_OPERATOR_*` at build time), or null when none is configured. */
export const OPERATOR: Operator | null = __PRUNE_OPERATOR__;
