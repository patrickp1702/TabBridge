/**
 * domains.ts — MAIN-world dispatch layer only.
 *
 * Domain/tool definitions live in chrome.storage.local and are managed on the
 * settings page; this file carries no data. It gives the in-page agent's tool
 * handlers a Promise-based call into the service worker via bridge.ts.
 *
 * Result contract: the promise RESOLVES with the tool's return value and
 * REJECTS with an Error when the call is denied, fails or gets no answer. A
 * failure never resolves — a tool may legitimately return an object with an
 * `error` key, so a resolved `{ error }` would be indistinguishable from data.
 */
import type { ExtToolCallMsg, ExtToolResultMsg } from "../utils/message";

/**
 * How long a call waits for EXT_TOOL_RESULT before it is rejected. Above the
 * connector relay's 90 s and the 40 s approval window, so a call that is still
 * legitimately in flight is not cut off; it only ends a wait nobody will answer
 * (no content script in this page, extension removed while the call was open).
 */
export const CALL_TIMEOUT_MS = 120_000;

/**
 * Pending call registry.
 * Key = request UUID → Value = settle fns of the awaiting Promise + its timeout.
 * Lives in MAIN world (page context) via page-injected.ts bundle.
 */
interface PendingCall { resolve: (result: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }
const pendingCalls = new Map<string, PendingCall>();

// Only register in page context (MAIN world). Service workers have no `window`.
if (typeof window !== "undefined") { // No I18N
  window.addEventListener("message", (event: MessageEvent) => {
    if (event.source !== window) return;
    const msg = event.data as ExtToolResultMsg;
    if (msg?.type !== "EXT_TOOL_RESULT") return; // No I18N
    const call = pendingCalls.get(msg.id);
    if (!call) return;
    pendingCalls.delete(msg.id);
    clearTimeout(call.timer);
    if (msg.ok) call.resolve(msg.result);
    else call.reject(new Error(msg.error || "Tool call failed")); // No I18N
  });
}

/**
 * Posts an EXT_TOOL_CALL to bridge.ts and returns a Promise that resolves
 * with the tool's result once the script has finished in the domain tab, or
 * rejects (see the result contract above).
 */
export function dispatchToolCall(
  domainName: string,
  toolName: string,
  args: Record<string, unknown>
): Promise<unknown> {
  const id = crypto.randomUUID();

  const msg: ExtToolCallMsg = {
    type: "EXT_TOOL_CALL", // No I18N
    id,
    domain: domainName,
    toolName,
    args,
  };

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (!pendingCalls.delete(id)) return;
      reject(new Error(`TabBridge did not answer ${domainName}/${toolName} within ${CALL_TIMEOUT_MS / 1000} s. Reload this page (and the extension, if it was updated) and try again.`)); // No I18N
    }, CALL_TIMEOUT_MS);
    pendingCalls.set(id, { resolve, reject, timer });
    window.postMessage(msg, window.location.origin);
  });
}
