/**
 * Whether to tell this device that the terms or the privacy page changed. Only a device that
 * syncs is told (it is the one the terms change applies to inside the app); dates are
 * `YYYY-MM-DD`, so text order is date order. A device that never recorded a date, or has an
 * unreadable one, counts as not having seen the change.
 */
export function noticeDue(p: { changedOn: string; seen: string | null; syncOn: boolean }): boolean {
  if (!p.syncOn) return false;
  if (p.seen === null || !/^\d{4}-\d{2}-\d{2}$/.test(p.seen)) return true;
  return p.seen < p.changedOn;
}
