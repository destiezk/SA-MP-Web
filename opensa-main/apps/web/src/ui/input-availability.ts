/** Window focus and document visibility are independent; ordinary input focus
 * inside this window (chat, dialogs) does not suspend gameplay by itself.
 */
export function observeInputAvailability(
  onChange: (available: boolean) => void,
  onRelease: () => void = (): void => undefined,
  host: Window = window,
  page: Document = document,
): () => void {
  let active = true;
  let last: boolean | undefined;
  const publish = (available: boolean): void => {
    if (!active || last === available) return;
    last = available;
    onChange(available);
  };
  const recompute = (): void => publish(page.visibilityState === 'visible' && page.hasFocus());
  // Some browsers update hasFocus after dispatch; a real window blur is itself
  // sufficient evidence of loss. Capture it before raw-device blur cleanup,
  // checking the target so chat/input blur cannot suspend the window.
  const blur = (event: Event): void => {
    if (event.target === event.currentTarget) publish(false);
  };
  // Sample after raw device handlers, including UI handlers that stop bubbling.
  // Chorded mouse button releases are pointermove events in Pointer Events.
  const release = (): void => {
    queueMicrotask(() => {
      if (active) onRelease();
    });
  };
  host.addEventListener('blur', blur, true);
  host.addEventListener('focus', recompute);
  host.addEventListener('keyup', release, true);
  host.addEventListener('pointerup', release, true);
  host.addEventListener('pointercancel', release, true);
  host.addEventListener('pointermove', release, true);
  page.addEventListener('visibilitychange', recompute);
  recompute();

  return (): void => {
    active = false;
    host.removeEventListener('blur', blur, true);
    host.removeEventListener('focus', recompute);
    host.removeEventListener('keyup', release, true);
    host.removeEventListener('pointerup', release, true);
    host.removeEventListener('pointercancel', release, true);
    host.removeEventListener('pointermove', release, true);
    page.removeEventListener('visibilitychange', recompute);
  };
}
