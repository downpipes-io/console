// The console rollback that stands in the Updates section when no update is offered.
//
//   node test/validate-console-rollback-standalone.ts
//
// The update card carries "Roll back console" in its per-component disclosure, and the card renders only
// while an update is offered or a verification is pending. After a console update with nothing newer on the
// channel, the section itself has to carry the control. It is shown by the engine's own rule for a recorded
// console target (engine src/admin/router-updates-components.ts consoleRollbackTargetFrom): lastConsole.fromVersion
// after applied, rolled-back, applied-unconfirmed or rollback-failed. Any other record gives "no-target". After
// rolled-back that target is the version already running, so the section does not offer it.
//
// lastConsole.fromVersion is a Cloudflare version id. A release number is named only where the engine's own
// history pairs that id with the release it uploaded.
//
// Every case renders the REAL Licence and updates body (screens/licence/view.ts).

import type { Caller, EngineClient, LicenceStatus, StatusReport, UpdateStatus, UpdateStatusRecord } from "../src/api.ts";
import { installDomShim, qs, qsa, textOf, flushAsync, markConnected, type ShimNode } from "./dom-shim.ts";
import { verdictReached } from "./lib/verdict-guard.ts"; // ARMS the completion guard: see test/lib/verdict-guard.ts

let failures = 0;
function ok(label: string, cond: boolean): void {
  console.log(cond ? `  ok   ${label}` : `  FAIL ${label}`);
  if (!cond) failures++;
}

installDomShim();
// The running bundle's version, as the build stamps it: it decides whether a console-only update is offered.
(globalThis as unknown as { __CONSOLE_VERSION__: string }).__CONSOLE_VERSION__ = "0.2.11";

const { render } = await import("../src/screens/licence/view.ts");
const { closeAllOverlays } = await import("../src/components/dialog.ts");
const { setCaller, setWhoamiAvailable } = await import("../src/lib/store.ts");

const OWNER = { email: "owner@example.test", role: "owner", customRole: null } as unknown as Caller;
const VIEWER = { email: "viewer@example.test", role: "viewer", customRole: null } as unknown as Caller;

const PREVIOUS_ID = "1f0c6f2e-6a53-4c43-9a1e-0d9c6c1b2a10";
const LIVE_ID = "7b2d9a44-0f1e-4b8a-8c57-3e2f5a9d6c21";

const licence: LicenceStatus = { tier: "community", valid: false, reason: "no licence configured", reasonCode: "no-token" };
const status = {
  service: "downpipe-engine", engineVersion: "0.3.9", signerConfigured: true, breakGlassConfigured: true,
  operationalConfigured: { public: true, private: true }, destConfigured: true, destKind: "r2",
  updateChannelConfigured: true, licenceConfigured: true,
} as StatusReport;

// Only the recommended version of each component matters here; the card reads nothing else from the map.
const components = (engine: string, consoleRecommended: string): NonNullable<UpdateStatus["components"]> =>
  ({ engine: { recommendedVersion: engine }, console: { recommendedVersion: consoleRecommended } }) as unknown as NonNullable<UpdateStatus["components"]>;
const noOffer: UpdateStatus = {
  configured: true, verified: true, currentVersion: "0.3.9", recommendedVersion: "0.3.9", updateAvailable: false,
  components: components("0.3.9", "0.2.11"),
} as UpdateStatus;

type Settled = NonNullable<UpdateStatusRecord["lastConsole"]>;
function consoleOutcome(extra: Partial<Settled> = {}): Settled {
  return { outcome: "applied", component: "console", recommendedVersion: "0.2.11", fromVersion: PREVIOUS_ID, toVersion: LIVE_ID, at: "2026-12-20T00:00:00.000Z", by: null, ...extra };
}
// The history entry of the apply that uploaded PREVIOUS_ID, which names its release.
const PREVIOUS_APPLY = consoleOutcome({ recommendedVersion: "0.2.10", toVersion: PREVIOUS_ID, fromVersion: "aa000000-0000-4000-8000-000000000000" });
const record = (extra: Partial<UpdateStatusRecord> = {}): UpdateStatusRecord => ({ pending: null, last: null, ...extra });
const applied = (extra: Partial<Settled> = {}): UpdateStatusRecord => record({ lastConsole: consoleOutcome(extra), history: [PREVIOUS_APPLY, consoleOutcome(extra)] });

interface Call {
  token: string;
  components: string[] | undefined;
}
function fakeEngine(answer: () => unknown = () => ({ component: "console", outcome: "reverted", toVersion: PREVIOUS_ID, steps: [] })): { engine: EngineClient; calls: Call[] } {
  const calls: Call[] = [];
  const engine = {
    rollbackPlan: () => Promise.resolve({ outcome: "dry-run", toVersion: PREVIOUS_ID, steps: [] }),
    rollbackUpdate: async (token: string, components?: string[]) => {
      calls.push({ token, components });
      return answer();
    },
  } as unknown as EngineClient;
  return { engine, calls };
}

function screen(updateState: UpdateStatusRecord | null, updates: UpdateStatus = noOffer, engine: EngineClient = fakeEngine().engine): ShimNode {
  closeAllOverlays();
  const root = render(engine, { licence, updates, status, updateState }, () => {}) as unknown as ShimNode;
  markConnected(root as never);
  return root;
}

type Btn = ShimNode & { click(): void; textContent: string; getAttribute(n: string): string | null; disabled?: boolean };
const buttons = (root: ShimNode): Btn[] => qsa(root as never, "button") as unknown as Btn[];
const consoleButtons = (root: ShimNode): Btn[] => buttons(root).filter((b) => String(b.textContent).startsWith("Roll back console"));
const STANDALONE = "licence.button.standalone-console-rollback";
const standalone = (root: ShimNode): Btn | undefined => buttons(root).find((b) => b.getAttribute("data-dp") === STANDALONE);
const text = (n: unknown): string => textOf(n as never);
const body = (): unknown => (globalThis as unknown as { document: { body: unknown } }).document.body;
const dialog = (): ShimNode | null => qs(body() as never, ".dialog--modal") as unknown as ShimNode | null;

const tokenBox = (root: ShimNode): string | undefined => (qs(root as never, "#update-component-token") as unknown as { value: string } | null)?.value;

function typeToken(root: ShimNode, id: string, value: string): void {
  const input = qs(root as never, `#${id}`) as unknown as { value: string } | null;
  if (input !== null) input.value = value;
}

async function answerConfirm(): Promise<string> {
  await flushAsync(20);
  const surface = dialog();
  if (surface === null) return "";
  const said = text(surface);
  buttons(surface).find((b) => String(b.textContent) === "Roll back")?.click();
  await flushAsync(40);
  return said;
}

async function main(): Promise<void> {
  setWhoamiAvailable(true);
  setCaller(OWNER);

  console.log("(1) an applied console update and nothing newer offered: the section carries the control");
  {
    const root = screen(applied());
    ok("(1a) one console rollback button", consoleButtons(root).length === 1 && standalone(root) !== undefined);
    ok("(1b) it names the release the engine recorded for that version", text(root).includes("Goes back to console version 0.2.10."));
    ok("(1c) with a release to name, the version id is not shown", !text(root).includes(PREVIOUS_ID));
    ok("(1d) it asks for the one-shot token", qs(root as never, "#update-component-token") !== null);
  }
  {
    const root = screen(record({ lastConsole: consoleOutcome(), history: [consoleOutcome()] }));
    ok("(1e) with no recorded release it says the previous console version and gives the id", text(root).includes(`Goes back to the previous console version (id ${PREVIOUS_ID}).`));
    ok("(1f) and names no release number as the destination", !text(root).includes("Goes back to console version"));
  }
  {
    const root = screen(record({ lastConsole: consoleOutcome() }));
    ok("(1g) an engine that sends no history: still shown, by id", standalone(root) !== undefined && text(root).includes(`(id ${PREVIOUS_ID})`));
  }

  console.log("\n(2) nothing recorded, nothing new");
  ok("(2a) no lastConsole", consoleButtons(screen(record())).length === 0);
  ok("(2b) lastConsole null", consoleButtons(screen(record({ lastConsole: null }))).length === 0);
  ok("(2c) no update record at all", consoleButtons(screen(null)).length === 0);

  console.log("\n(3) the engine's own rule for a recorded target");
  {
    for (const outcome of ["applied", "applied-unconfirmed", "rollback-failed"] as const) {
      ok(`(3) ${outcome} gives a target: shown`, standalone(screen(applied({ outcome }))) !== undefined);
    }
    for (const outcome of ["refused", "superseded", "expired", "no-update", "dry-run", "promoted"] as const) {
      ok(`(3) ${outcome} gives no target: hidden`, consoleButtons(screen(applied({ outcome }))).length === 0);
    }
    ok("(3) an empty fromVersion gives no target", consoleButtons(screen(applied({ fromVersion: "" }))).length === 0);
    ok("(3) a blank fromVersion gives no target", consoleButtons(screen(applied({ fromVersion: "   " }))).length === 0);
    const noFrom = consoleOutcome();
    delete noFrom.fromVersion;
    ok("(3) no fromVersion gives no target", consoleButtons(screen(record({ lastConsole: noFrom }))).length === 0);
  }

  console.log("\n(4) already rolled back: the recorded target is the running version");
  {
    // The record a standalone console rollback writes: recommendedVersion and fromVersion are both the id
    // reverted to.
    const rolledBack = consoleOutcome({ outcome: "rolled-back", recommendedVersion: PREVIOUS_ID, fromVersion: PREVIOUS_ID, toVersion: LIVE_ID });
    const a = screen(record({ lastConsole: rolledBack, history: [rolledBack] }));
    ok("(4a) after a console rollback: no control", consoleButtons(a).length === 0 && !text(a).includes("Goes back to"));
    // The record an apply writes when its promote did not land: fromVersion is the version still running.
    const auto = consoleOutcome({ outcome: "rolled-back" });
    const b = screen(record({ lastConsole: auto, history: [PREVIOUS_APPLY, auto] }));
    ok("(4b) after an automatic console rollback: no control", consoleButtons(b).length === 0 && !text(b).includes("Goes back to"));
    // The history can pair the earlier id with the running release, where one release was uploaded twice.
    const twice = consoleOutcome({ recommendedVersion: "0.2.11", toVersion: PREVIOUS_ID, fromVersion: "aa000000-0000-4000-8000-000000000000" });
    const c = screen(record({ lastConsole: consoleOutcome(), history: [twice, consoleOutcome()] }));
    ok("(4c) it never says it goes back to the running release", standalone(c) !== undefined && !text(c).includes("Goes back to console version 0.2.11"));
    ok("(4d) it names the earlier upload by id", text(c).includes(`Goes back to the previous console version (id ${PREVIOUS_ID}).`));
  }

  console.log("\n(5) the update card is shown: never two console rollback buttons");
  {
    const engineOffer: UpdateStatus = { ...noOffer, recommendedVersion: "0.3.10", updateAvailable: true, components: components("0.3.10", "0.2.11") };
    const a = screen(applied(), engineOffer);
    ok("(5a) an engine offer: only the card's console rollback", consoleButtons(a).length === 1 && standalone(a) === undefined);
    const consoleOffer: UpdateStatus = { ...noOffer, components: components("0.3.9", "0.2.12") };
    const b = screen(applied(), consoleOffer);
    ok("(5b) a console-only offer: only the card's console rollback", consoleButtons(b).length === 1 && standalone(b) === undefined);
    const pending = { fromVersion: "v-a", toVersion: "v-b", recommendedVersion: "0.3.10", promotedAt: 1, promotedBy: null };
    const c = screen({ ...applied(), pending });
    ok("(5c) a verification pending: no standalone console rollback", standalone(c) === undefined);
  }

  console.log("\n(6) a Viewer is refused with the reason");
  {
    setCaller(VIEWER);
    const { engine, calls } = fakeEngine();
    const root = screen(applied(), noOffer, engine);
    const btn = standalone(root);
    ok("(6a) the control is there and marked disabled", btn !== undefined && btn.getAttribute("aria-disabled") === "true");
    ok("(6b) the reason is on screen", text(root).includes("Rolling back the console is owner only.") && text(btn).includes("Requires"));
    typeToken(root, "update-component-token", "tok");
    btn?.click();
    await flushAsync(20);
    ok("(6c) a click opens no confirm and sends nothing", dialog() === null && calls.length === 0);
    setCaller(OWNER);
  }

  console.log("\n(7) the token and confirm rule, and what the operator reads afterwards");
  {
    const { engine, calls } = fakeEngine();
    const root = screen(applied(), noOffer, engine);
    standalone(root)?.click();
    await flushAsync(20);
    ok("(7a) no token: no confirm and no call", dialog() === null && calls.length === 0);
    typeToken(root, "update-component-token", "tok-console");
    standalone(root)?.click();
    const said = await answerConfirm();
    ok("(7b) the confirm is the console rollback's", said.includes("Roll back the console") && said.includes("Roll the console back to its previous version?"));
    ok("(7c) one call, for the console only, with the token", calls.length === 1 && calls[0]!.token === "tok-console" && JSON.stringify(calls[0]!.components) === '["console"]');
    ok("(7d) success carries the reload note", text(root).includes("Console rolled back. Reload this page to make sure you are on the served version"));
    ok("(7e) the control is usable again", standalone(root) !== undefined && standalone(root)?.disabled !== true);
  }
  {
    const { engine } = fakeEngine(() => ({ component: "console", outcome: "failed", toVersion: PREVIOUS_ID, steps: [{ step: "deploy-known-good", ok: false, detail: "refused by Cloudflare" }], reason: "could not deploy it" }));
    const root = screen(applied(), noOffer, engine);
    typeToken(root, "update-component-token", "tok");
    standalone(root)?.click();
    await answerConfirm();
    ok("(7f) a failed rollback is shown as failed", text(root).includes("The console rollback could not be completed: could not deploy it."));
    ok("(7g) and never as done", !text(root).includes("Console rolled back"));
  }
  {
    const { engine } = fakeEngine(() => {
      throw new Error("roll back update: rollback is rate limited, try again shortly: 429");
    });
    const root = screen(applied(), noOffer, engine);
    typeToken(root, "update-component-token", "tok");
    standalone(root)?.click();
    await answerConfirm();
    const errors = qsa(root as never, ".field__error") as unknown as Array<ShimNode & { getAttribute(n: string): string | null }>;
    ok("(7h) a refused call is shown as an error", errors.some((e) => e.getAttribute("role") === "alert" && text(e).includes("rate limited")));
  }

  // The engine's two reasons for an unconfirmed console rollback (engine src/admin/update-orchestrate.ts).
  const consoleOffer: UpdateStatus = { ...noOffer, components: components("0.3.9", "0.2.12") };
  const reasons = [
    "the console rollback was accepted but the live deployment reads as a different version; investigate from the Cloudflare dashboard.",
    `rolled the console back to version ${PREVIOUS_ID}, but the confirmation read failed (timeout); reload the console in your browser to verify.`,
  ];
  for (const [where, updates] of [["the section", noOffer], ["the card", consoleOffer]] as const) {
    for (const reason of reasons) {
      const { engine } = fakeEngine(() => ({ component: "console", outcome: "reverted-unverified", toVersion: PREVIOUS_ID, steps: [], reason }));
      const root = screen(applied(), updates, engine);
      typeToken(root, "update-component-token", "tok");
      consoleButtons(root)[0]?.click();
      await answerConfirm();
      ok(`(7i) ${where}: sent, and not confirmed`, text(root).includes("The console rollback was sent, but the engine could not confirm which console version is live."));
      ok(`(7j) ${where}: reload and check the version`, text(root).includes("Reload this page and check the console version"));
      ok(`(7k) ${where}: never read as finished`, !text(root).includes("Console rolled back") && !text(root).includes("rolled the console back"));
    }
  }

  console.log("\n(9) the token field is cleared as soon as the call has taken the value");
  {
    const answers: ReadonlyArray<readonly [string, () => unknown]> = [
      ["success", () => ({ component: "console", outcome: "reverted", toVersion: PREVIOUS_ID, steps: [] })],
      ["refusal", () => ({ component: "console", outcome: "failed", toVersion: PREVIOUS_ID, steps: [], reason: "could not deploy it" })],
      ["error", () => { throw new Error("roll back update: rate limited: 429"); }],
    ];
    for (const [where, updates] of [["the section", noOffer], ["the card", consoleOffer]] as const) {
      for (const [name, answer] of answers) {
        let atCall: string | undefined;
        let root: ShimNode | null = null;
        const { engine, calls } = fakeEngine(() => {
          atCall = tokenBox(root!);
          return answer();
        });
        root = screen(applied(), updates, engine);
        typeToken(root, "update-component-token", "tok-once");
        consoleButtons(root)[0]?.click();
        await answerConfirm();
        ok(`(9a) ${where}, ${name}: the call took the token`, calls.length === 1 && calls[0]!.token === "tok-once");
        ok(`(9b) ${where}, ${name}: the field is empty once the call has it`, atCall === "");
        ok(`(9c) ${where}, ${name}: and stays empty`, tokenBox(root) === "");
      }
    }
    // The per-component apply takes the same field.
    const taken: string[] = [];
    const applying = {
      applyUpdate: async (args: { token?: string }) => {
        taken.push(args.token ?? "");
        throw new Error("apply update: refused: 403");
      },
    } as unknown as EngineClient;
    const card = screen(applied(), consoleOffer, applying);
    typeToken(card, "update-component-token", "tok-apply");
    buttons(card).find((b) => String(b.textContent) === "Update console only")?.click();
    await flushAsync(40);
    ok("(9d) a per-component apply that is refused: the call took the token", taken.length === 1 && taken[0] === "tok-apply");
    ok("(9e) and the field is empty", tokenBox(card) === "");
    // A confirm that is dismissed takes nothing, so the pasted token stays.
    const { engine, calls } = fakeEngine();
    const root = screen(applied(), noOffer, engine);
    typeToken(root, "update-component-token", "tok-kept");
    standalone(root)?.click();
    await flushAsync(20);
    buttons(dialog()!).find((b) => String(b.textContent) === "Cancel")?.click();
    await flushAsync(20);
    ok("(9f) a dismissed confirm sends nothing and keeps the token", calls.length === 0 && tokenBox(root) === "tok-kept");
  }

  console.log("\n(8) an engine rollback control beside it still sends only the engine");
  {
    const { engine, calls } = fakeEngine(() => ({ outcome: "reverted", toVersion: "v-old", steps: [] }));
    const engineApplied = { outcome: "applied" as const, recommendedVersion: "0.3.9", fromVersion: "v-old", toVersion: "v-new", at: "2026-12-20T00:00:00.000Z", by: null };
    const root = screen({ ...applied(), last: engineApplied }, noOffer, engine);
    const engineBtn = buttons(root).find((b) => b.getAttribute("data-dp") === "licence.button.rollback");
    ok("(8a) both controls stand", engineBtn !== undefined && standalone(root) !== undefined);
    typeToken(root, "update-rollback-token", "tok-engine");
    engineBtn?.click();
    await answerConfirm();
    ok("(8b) the engine control names no component", calls.length === 1 && calls[0]!.token === "tok-engine" && calls[0]!.components === undefined);
  }

  console.log(`\nVERDICT: ${failures === 0 ? "PASS" : "FAIL"} failures=${failures}`);
  verdictReached(failures);
  if (failures > 0) (globalThis as unknown as { process: { exit(code: number): never } }).process.exit(1);
}

main().catch((e) => {
  console.error(e);
  (globalThis as unknown as { process: { exit(code: number): never } }).process.exit(1);
});
