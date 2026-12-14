/**
 * inject.ts — the code a tool script is wrapped in before it is injected into
 * a domain tab, and how its outcome is read back. Pure (no chrome.*), so it is
 * unit-testable in plain Node.
 *
 * The wrapper does three things:
 *  1. Refuses to run on any origin but the expected one. `location.origin` is
 *     [LegacyUnforgeable], so the guard holds even in the MAIN world of a
 *     hostile document that navigated between the worker's check and the run.
 *  2. Passes `args` as a JSON literal — valid JS, no JSON.parse the page could patch.
 *  3. Reports the outcome as an explicit envelope. chrome.userScripts.execute()
 *     does NOT surface a rejected promise: a script that throws (every tool
 *     script is an async function body, so every throw is a rejection) came
 *     back as an empty result and looked like a tool that returned `null`.
 *     Catching inside the injected code and returning { ok, value | error }
 *     makes failures reach the caller as failures.
 */

/** Marker key of the envelope the injected code resolves with. */
const ENVELOPE_KEY = "tabbridgeToolOutcome"; // No I18N

/** Builds the code string for chrome.userScripts.execute(). `scriptStr` is a function body with `args` in scope. */
export function buildToolCode(scriptStr: string, args: Record<string, unknown>, expectedOrigin: string): string {
  const origin = JSON.stringify(expectedOrigin);
  const guard = `if (location.origin !== ${origin}) throw new Error("TabBridge: domain tab is at " + location.origin + ", expected " + ${origin});`; // No I18N
  return (
    `(async function(){ try { return { ${ENVELOPE_KEY}: "ok", value: await (async function(args){ ${guard}\n${scriptStr}\n})(${JSON.stringify(args)}) }; } ` + // No I18N
    `catch (e) { return { ${ENVELOPE_KEY}: "error", error: String(e && e.message !== undefined ? e.message : e) }; } })()` // No I18N
  );
}

/**
 * Turns what chrome.userScripts.execute() returned for one frame into the
 * tool's value, or throws with a message fit for the caller. `injection` is
 * undefined when the frame went away; `injection.error` is set for errors
 * Chrome itself reports (e.g. a script that does not parse).
 */
export function readToolOutcome(injection: { result?: unknown; error?: unknown } | undefined): unknown {
  const chromeError = injection?.error;
  if (chromeError) {
    const msg = typeof chromeError === "object" && chromeError !== null && "message" in chromeError ? String((chromeError as { message: unknown }).message) : String(chromeError); // No I18N
    throw new Error(`Tool script failed in the domain tab: ${msg}`); // No I18N
  }
  const env = injection?.result as { [ENVELOPE_KEY]?: unknown; value?: unknown; error?: unknown } | null | undefined;
  if (typeof env === "object" && env !== null && env[ENVELOPE_KEY] === "ok") return env.value ?? null; // No I18N
  if (typeof env === "object" && env !== null && env[ENVELOPE_KEY] === "error") throw new Error(`Tool script failed in the domain tab: ${String(env.error)}`); // No I18N
  // No envelope at all: the script never finished (tab navigated or closed mid-run) or could not be parsed.
  throw new Error("Tool script produced no result: the domain tab navigated or closed while it was running, or the script has a syntax error."); // No I18N
}
