// Opening or reloading /downpipes/new, /downpipes/<id>/edit or /downpipes?action=import directly: the
// route waits for the identity read before it decides.
//
//   node test/validate-owner-direct-route.ts
//
// Everything here goes through the console's own parts: app.ts (the entry, booted afresh for every direct
// open), the real router writing to a recorded history, the real store, the real EngineClient over a
// stubbed fetch and the real screen. The test decides only when, and with what, the engine answers the two
// reads that race: GET /admin/whoami and GET /admin/downpipes. Both orderings are driven.
//
// An Owner is never told permission is missing and keeps the address. A Viewer and a signed-out person
// stay refused. A failed or slow identity read ends in a retry. A render that has been replaced does not
// act later. A read that ends after a later one has ended changes nothing. A 401 that arrives after the
// bound goes to sign-in while the retry is still on screen and no later read exists.

import { installDomShim } from "./dom-shim.ts";

installDomShim();

import { qs, qsa, textOf, flushAsync } from "./dom-shim.ts";
import { verdictReached } from "./lib/verdict-guard.ts"; // ARMS the completion guard: see test/lib/verdict-guard.ts

let failures = 0;
function ok(label: string, cond: boolean): void {
  console.log(cond ? `  ok   ${label}` : `  FAIL ${label}`);
  if (!cond) failures++;
}

const g = globalThis as unknown as Record<string, unknown> & { fetch: (input: unknown, init?: unknown) => Promise<Response> };

const loc = { origin: "https://console.test", protocol: "https:", host: "console.test", hostname: "console.test", pathname: "/", search: "", hash: "" };
function moveTo(url: unknown): void {
  const u = new URL(String(url), "https://console.test");
  loc.pathname = u.pathname;
  loc.search = u.search;
  loc.hash = u.hash;
}
const writeUrl = (_s: unknown, _t: unknown, url?: unknown): void => {
  if (url !== undefined) moveTo(url);
};
g.location = loc;
g.history = { pushState: writeUrl, replaceState: writeUrl };
const address = (): string => loc.pathname + loc.search;

// The wait the screen allows the identity read is taken over, so "slow" is driven without sleeping: a timer
// of exactly that length is held here until the test fires it.
const SLOW_MS = 8000;
let slowTimers: Array<() => void> = [];
const win = (globalThis as unknown as { window: { setTimeout: (fn: () => void, ms?: number) => number } }).window;
const realSetTimeout = win.setTimeout.bind(win);
win.setTimeout = (fn: () => void, ms?: number): number => {
  if (ms !== SLOW_MS) return realSetTimeout(fn, ms);
  slowTimers.push(fn);
  return realSetTimeout(() => {}, 0);
};

// ---- the engine --------------------------------------------------------------------------------------

const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const whoAs = (role: "owner" | "viewer") => (): Response => json(200, { method: "passkey", email: `${role}@test`, role, roleSource: "email", groups: [], isOnlyOwner: role === "owner" });
const OWNER = whoAs("owner");
const VIEWER = whoAs("viewer");
const SIGNED_OUT = (): Response => json(401, { error: "unauthorised" });
const BROKEN = (): Response => json(500, { error: "boom" });
const DOWNPIPES = (): Response =>
  json(200, [{ config: { id: "dp1", name: "dp1", cadenceSeconds: 3600, enabled: true, source: { type: "kv", binding: "KV_a", include: [], exclude: [] } }, nextRunAt: Date.now() + 3_600_000, lastRunId: null, inFlight: false }]);

// One read the test answers when it chooses. With an answer set it replies at once; held, every call waits
// for release().
class Read {
  calls = 0;
  private answer: (() => Response) | null = null;
  private waiting: Array<(r: Response) => void> = [];
  set(answer: (() => Response) | null): void {
    this.answer = answer;
    this.waiting = [];
    this.calls = 0;
  }
  take(): Promise<Response> {
    this.calls++;
    const answer = this.answer;
    if (answer) return Promise.resolve(answer());
    return new Promise<Response>((resolve) => this.waiting.push(resolve));
  }
  async release(answer: () => Response): Promise<void> {
    this.answer = answer;
    for (const resolve of this.waiting.splice(0)) resolve(answer());
    await settle();
  }
  // Answers ONE held call, counted from the oldest still held; the rest, and later calls, stay held.
  async releaseOne(index: number, answer: () => Response): Promise<void> {
    const [resolve] = this.waiting.splice(index, 1);
    resolve?.(answer());
    await settle();
  }
}
const whoami = new Read();
const list = new Read();
g.fetch = async (input: unknown): Promise<Response> => {
  const path = new URL(String(input), "https://console.test").pathname;
  if (path === "/admin/whoami") return whoami.take();
  if (path === "/admin/downpipes") return list.take();
  return json(404, {});
};

async function settle(): Promise<void> {
  for (let i = 0; i < 4; i++) {
    await flushAsync();
    await new Promise<void>((r) => realSetTimeout(r, 0));
  }
}

// ---- the console -------------------------------------------------------------------------------------

const store = await import("../src/lib/store.ts");
const nav = await import("../src/lib/nav.ts");
const { closeAllOverlays } = await import("../src/components/dialog.ts");
const screen = await import("../src/screens/sources-downpipes.ts");

let boots = 0;
// open is a direct open or a reload of `path`: nothing is known about the caller and the console boots from
// its entry point. null holds that read until the test releases it.
async function open(path: string, who: (() => Response) | null, downpipes: (() => Response) | null): Promise<void> {
  closeAllOverlays();
  for (const t of qsa(document, ".toast")) t.remove();
  document.getElementById("app")?.remove();
  const host = document.createElement("div");
  host.id = "app";
  document.body.appendChild(host);
  store.clearSessionData();
  screen._testResetFreshnessPacing();
  slowTimers = [];
  moveTo(path);
  whoami.set(who);
  list.set(downpipes);
  store.connect("https://engine.example.invalid");
  await import(`../src/app.ts?open=${++boots}`);
  await settle();
}

// ---- what the operator sees --------------------------------------------------------------------------

const page = (): string => textOf(document.body);
const refused = (): boolean => page().includes("Requires permission") || page().includes("has not reported your role");
const toasts = (): number => qsa(document, ".toast").length;
const dialogs = (): number => qsa(document, '[aria-modal="true"]').length;
const waiting = (): boolean => qs(document, "main .skeleton-block") !== null;
const retryButton = (): ReturnType<typeof qs> => qs(document, '[data-dp="components-error-view.button.reload"]');

const ROUTES = [
  { name: "create", path: "/downpipes/new", ownerAt: "/downpipes/new", viewerAt: "/downpipes", form: () => page().includes("New downpipe") && dialogs() === 1 },
  { name: "edit", path: "/downpipes/dp1/edit", ownerAt: "/downpipes/dp1/edit", viewerAt: "/downpipes/dp1", form: () => qs(document, '[data-dp="sources-downpipes.button.save"]') !== null },
  { name: "import", path: "/downpipes?action=import", ownerAt: "/downpipes", viewerAt: "/downpipes", form: () => page().includes("Import a list of downpipes") },
];

async function main(): Promise<void> {
  for (const route of ROUTES) {
    console.log(`\n(1) ${route.name}: an Owner, the identity read answers late`);
    await open(route.path, null, DOWNPIPES);
    ok("the address is kept while the role is unread", address() === route.path);
    ok("no refusal is shown", !refused() && toasts() === 0);
    ok("the page shows a loading state and no form", waiting() && !route.form());
    await whoami.release(OWNER);
    ok("the form opens once the Owner is known", route.form());
    ok("no refusal is shown", !refused());
    ok("the address is the route's own", address() === route.ownerAt);
    ok("one identity read served the boot and the route", whoami.calls === 1);

    console.log(`\n(2) ${route.name}: an Owner, the downpipe list answers late`);
    await open(route.path, OWNER, null);
    ok("the address is kept while the list loads", address() === route.path);
    ok("no refusal is shown", !refused() && toasts() === 0);
    await list.release(DOWNPIPES);
    ok("the form opens once the list lands", route.form());
    ok("exactly one dialog is open", dialogs() === 1);
    ok("no refusal is shown", !refused() && toasts() === 0);
    ok("the address is the route's own", address() === route.ownerAt);

    console.log(`\n(3) ${route.name}: a Viewer stays refused, whichever read answers last`);
    await open(route.path, null, DOWNPIPES);
    ok("no refusal is shown before the role is known", !refused() && address() === route.path);
    await whoami.release(VIEWER);
    ok("identity late: no form", !route.form() && dialogs() <= (route.name === "edit" ? 1 : 0));
    ok("identity late: the Viewer is told the role does not hold the permission", page().includes("your Viewer role does not hold it"));
    ok("identity late: the address moves off the route", address() === route.viewerAt);
    await open(route.path, VIEWER, null);
    await list.release(DOWNPIPES);
    ok("list late: no form", !route.form());
    ok("list late: refused, and off the route", page().includes("your Viewer role does not hold it") && address() === route.viewerAt);
  }

  console.log("\n(4) a signed-out person goes to sign-in and sees no form");
  for (const route of ROUTES) {
    await open(route.path, null, SIGNED_OUT);
    await whoami.release(SIGNED_OUT);
    ok(`${route.name}: the sign-in screen, keeping where they were going`, address() === `/passkey?next=${encodeURIComponent(route.path)}`);
    ok(`${route.name}: no form and no permission message`, !route.form() && !page().includes("Requires permission"));
  }

  console.log("\n(5) a failed identity read ends in a retry, never in the form or a permission message");
  for (const route of ROUTES) {
    await open(route.path, BROKEN, DOWNPIPES);
    ok(`${route.name}: a retry is offered`, retryButton() !== null && textOf(retryButton()!).includes("Try again"));
    ok(`${route.name}: the address is kept`, address() === route.path);
    ok(`${route.name}: no form, no permission message, no toast`, !route.form() && !page().includes("Requires permission") && toasts() === 0);
    whoami.set(OWNER);
    retryButton()?.click();
    await settle();
    ok(`${route.name}: the retry reads the identity again and the form opens`, whoami.calls === 1 && route.form() && address() === route.ownerAt);
  }

  console.log("\n(6) a slow identity read ends in a retry");
  await open("/downpipes/new", null, DOWNPIPES);
  ok("the screen bounds its wait at 8 seconds", slowTimers.length === 1);
  ok("no retry before the bound", retryButton() === null && waiting());
  for (const fire of slowTimers.splice(0)) fire();
  await settle();
  ok("past the bound a retry is offered", retryButton() !== null);
  ok("the address is kept, with no form and no permission message", address() === "/downpipes/new" && dialogs() === 0 && !page().includes("Requires permission"));
  retryButton()?.click();
  await settle();
  ok("the retry issues a new read instead of waiting on the slow one", whoami.calls === 2 && waiting());
  await whoami.release(OWNER);
  ok("the form opens when the read answers", ROUTES[0]!.form() && address() === "/downpipes/new");

  console.log("\n(7) a route opened inside the console after the identity read failed");
  await open("/downpipes", BROKEN, DOWNPIPES);
  whoami.set(BROKEN);
  nav.navigate("/downpipes/new");
  await settle();
  ok("a fresh read is made and, failing, ends in a retry", whoami.calls === 1 && retryButton() !== null);
  ok("the address is kept, with no form and no permission toast", address() === "/downpipes/new" && dialogs() === 0 && toasts() === 0);

  console.log("\n(8) the passkey sign-in hands back to the route");
  await open("/downpipes/new", SIGNED_OUT, SIGNED_OUT);
  ok("starts on the sign-in screen", loc.pathname === "/passkey");
  whoami.set(OWNER);
  list.set(DOWNPIPES);
  await nav.onAuthenticated("/downpipes/new");
  await settle();
  ok("the form opens", ROUTES[0]!.form() && address() === "/downpipes/new" && !refused());
  ok("the sign-in made one identity read", whoami.calls === 1);

  console.log("\n(9) a render that has been replaced does not act later");
  for (const route of ROUTES) {
    await open("/downpipes", OWNER, DOWNPIPES);
    screen._testResetFreshnessPacing();
    list.set(null);
    nav.navigate(route.path);
    await settle();
    nav.navigate("/signed-out");
    await settle();
    const left = address();
    await list.release(DOWNPIPES);
    ok(`${route.name}: the list landing after the operator left opens nothing and says nothing`, dialogs() === 0 && toasts() === 0 && address() === left);
  }
  {
    await open("/downpipes/new", null, DOWNPIPES);
    nav.navigate("/signed-out");
    await settle();
    const left = address();
    for (const fire of slowTimers.splice(0)) fire();
    await whoami.release(SIGNED_OUT);
    ok("an identity read that ends after the operator left moves nothing", address() === left && dialogs() === 0 && toasts() === 0 && retryButton() === null);
  }

  console.log("\n(10) an older identity read ends after a later one has ended: nothing changes");
  for (const [how, late] of [["in a 500", BROKEN], ["in a 401", SIGNED_OUT], ["in a success", VIEWER]] as const) {
    await open("/downpipes/new", null, DOWNPIPES);
    void nav.refreshIdentity();
    await settle();
    ok(`${how}: two reads are held`, whoami.calls === 2);
    await whoami.releaseOne(1, OWNER);
    ok(`${how}: the later read lands and the form opens`, ROUTES[0]!.form());
    const before = page();
    await whoami.releaseOne(0, late);
    ok(`${how}: the stored caller is still the Owner`, store.getCaller()?.role === "owner" && store.isWhoamiAvailable());
    ok(`${how}: the shell and the page read the same`, page() === before);
    ok(`${how}: the address is kept and nothing is said`, address() === "/downpipes/new" && dialogs() === 1 && toasts() === 0);
  }

  const past = async (path: string): Promise<void> => {
    await open(path, null, DOWNPIPES);
    for (const fire of slowTimers.splice(0)) fire();
    await settle();
  };

  console.log("\n(11) a 401 that arrives after the bound");
  for (const route of ROUTES) {
    await past(route.path);
    ok(`${route.name}: the retry is on screen`, retryButton() !== null);
    await whoami.release(SIGNED_OUT);
    ok(`${route.name}: the sign-in screen, keeping where they were going`, address() === `/passkey?next=${encodeURIComponent(route.path)}`);
    ok(`${route.name}: no retry, form or permission message`, retryButton() === null && !route.form() && !page().includes("Requires permission"));
  }
  await past("/downpipes/new");
  retryButton()?.click();
  await settle();
  await whoami.releaseOne(0, SIGNED_OUT);
  ok("after Try again, the older 401 does not leave", address() === "/downpipes/new" && waiting());
  await whoami.releaseOne(0, OWNER);
  ok("and the newer read opens the form", ROUTES[0]!.form());

  await past("/downpipes/new");
  void nav.refreshIdentity();
  await settle();
  await whoami.releaseOne(0, SIGNED_OUT);
  ok("with a later read still running, the older 401 does not leave", address() === "/downpipes/new" && retryButton() !== null);
  await whoami.releaseOne(0, OWNER);
  ok("and the later read opens the form", ROUTES[0]!.form() && address() === "/downpipes/new");

  await past("/downpipes/new");
  void nav.refreshIdentity();
  await settle();
  await whoami.releaseOne(1, BROKEN);
  await whoami.releaseOne(0, SIGNED_OUT);
  ok("after a later read failed, the older 401 does not leave", address() === "/downpipes/new" && retryButton() !== null);
  await past("/downpipes/new");
  nav.navigate("/downpipes");
  await settle();
  ok("the operator left the retry, with no second identity read", address() === "/downpipes" && retryButton() === null && whoami.calls === 1);
  await whoami.release(SIGNED_OUT);
  ok("the 401 then moves nothing", address() === "/downpipes" && toasts() === 0);

  console.log(`\n${failures === 0 ? "OWNER DIRECT ROUTE OK: the route decision waits for the identity read" : `${failures} FAILURE(S)`}`);
  verdictReached(failures);
  // The booted consoles keep timers alive, so leave explicitly, after stdout has drained.
  const proc = (globalThis as unknown as { process: { exit(code: number): never; stdout: { write(s: string, cb: () => void): void } } }).process;
  proc.stdout.write("", () => proc.exit(failures > 0 ? 1 : 0));
}

main().catch((e) => {
  console.error(e);
  (globalThis as unknown as { process: { exit(code: number): never } }).process.exit(1);
});
