/**
 * foreground.ts — brings a tool's tab AND its browser window to the front
 * while the tool runs, then puts the previously shown tab back.
 *
 * Why: tool tabs are opened in the background. That is fine for tools that
 * only `fetch`, but a tool that DRIVES A PAGE'S UI depends on the page doing
 * its own work, and Chrome throttles timers and stops animation frames in
 * hidden tabs — a heavy single-page app can take tens of seconds to render
 * what it shows instantly when visible, or never finish. Making the tab the
 * active one is not enough: on macOS a browser window that another app covers
 * completely is treated as hidden too, front tab included. So the window is
 * raised above other apps as well.
 *
 * This is intrusive — the browser jumps in front of whatever the user is doing
 * — so it is strictly opt-in per tool (`StoredTool.foreground`, off by
 * default) and never applied to a tool that does not ask for it.
 *
 * Afterwards the tab that was showing is restored. The window stays where it
 * is: an extension cannot hand focus back to another application.
 *
 * The browser API is injected so this is unit-testable in plain Node.
 */
export interface ForegroundTabs {
  get(tabId: number): Promise<{ id?: number; active: boolean; windowId: number }>;
  query(q: { active: true; windowId: number }): Promise<Array<{ id?: number }>>;
  update(tabId: number, props: { active: true }): Promise<unknown>;
  /** Brings the browser window in front of other windows and applications (un-minimising it if needed). */
  raiseWindow(windowId: number): Promise<unknown>;
}

interface Hold { count: number; ready: Promise<void>; restore?: number }

export function createForeground(tabs: ForegroundTabs) {
  // One hold per tab, counted: overlapping calls on the same tab share it, and the previous tab comes back
  // only when the last of them has finished.
  const holds = new Map<number, Hold>();

  async function show(tabId: number, hold: Hold): Promise<void> {
    let windowId: number | undefined;
    try {
      const tab = await tabs.get(tabId);
      windowId = tab.windowId;
      if (!tab.active) {
        const [front] = await tabs.query({ active: true, windowId: tab.windowId });
        await tabs.update(tabId, { active: true });
        if (front?.id !== undefined && front.id !== tabId) hold.restore = front.id;
      }
    } catch { /* best effort: the call still runs, just in a background tab */ }
    // Raise the window even when the tab was already its active one: the window itself may be covered.
    if (windowId !== undefined) { try { await tabs.raiseWindow(windowId); } catch { /* best effort */ } }
  }

  /** Runs `run` with `tabId` as the active tab of a raised window. */
  return async function withForeground<T>(tabId: number, run: () => Promise<T>): Promise<T> {
    let hold = holds.get(tabId);
    if (hold) hold.count++;
    else {
      hold = { count: 1, ready: Promise.resolve() };
      holds.set(tabId, hold);
      hold.ready = show(tabId, hold);
    }
    await hold.ready;
    try {
      return await run();
    } finally {
      if (--hold.count === 0) {
        holds.delete(tabId);
        // Put the earlier tab back only if ours is still the one in front: if the user switched tabs
        // meanwhile, their choice stands.
        if (hold.restore !== undefined) {
          try { if ((await tabs.get(tabId)).active) await tabs.update(hold.restore, { active: true }); } catch { /* one of the tabs is gone */ }
        }
      }
    }
  };
}
