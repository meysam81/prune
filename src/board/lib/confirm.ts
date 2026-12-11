import { shallowRef, type ShallowRef } from "vue";

/** What prune's own confirmation dialog asks: its heading, its sentence, its action button. */
export interface ConfirmRequest {
  title: string;
  body: string;
  action: string;
}

/** The question the one mounted `ConfirmDialog` shows, or null. */
export const pending: ShallowRef<ConfirmRequest | null> = shallowRef(null);

let resolve: ((yes: boolean) => void) | null = null;

/** Asks in prune's own dialog. A request made while another is open answers that one no. */
export function confirm(request: ConfirmRequest): Promise<boolean> {
  answer(false);
  pending.value = request;
  return new Promise((r) => (resolve = r));
}

/**
 * Answers `of`, the pending request unless one is named. Once another request has replaced
 * `of` this does nothing: a late close event from the earlier dialog cannot answer the next.
 */
export function answer(yes: boolean, of: ConfirmRequest | null = pending.value): void {
  if (of === null || of !== pending.value) return;
  pending.value = null;
  resolve?.(yes);
  resolve = null;
}
