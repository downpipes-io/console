// The rollback confirm: before a token is spent on a rollback, read the rollback plan (client-update.ts
// rollbackPlan, a token-free dry-run read). The confirm dialog then NAMES THE TARGET the plan resolved (by the
// release it was applied as, never by its Cloudflare version id), and the confirmed rollback carries that target back as
// expectToVersion, so an engine that carries the stale-target guard (its plan says guardsTarget:true) refuses
// (409, nothing deployed) when its recorded known-good moved between the confirm and the request. When the plan reports paired:true (rolling the engine back would violate the live
// console's persisted minEngineVersion floor, so the engine bundles a console rollback with it rather than
// stranding an incompatible pair), the dialog also shows the exact paired line and the operator must proceed
// knowingly. It serves the standalone rollback control (rollback.ts) and both per-component rollback buttons
// (update-components-advanced.ts); a console plan never reports paired, so the console button gets the target
// line only.
//
// BEST-EFFORT BY DESIGN: rollbackPlan is a dry-run read against an engine that may predate it; any failure
// (an older engine's ordinary token-required refusal, a transport fault) is treated as "no plan available",
// so the confirm falls back to the plain body with no target line and no expectToVersion, rather than
// blocking or erroring.

import { confirmModal } from "../../components/modal.ts";
import { h } from "../../lib/dom.ts";
import { validReleaseVersion } from "./shared.ts";
import { PAIRED_ROLLBACK_LINE } from "./update-outcome-copy.ts";
import type { EngineClient, UpdateComponentId } from "../../api.ts";

// RollbackConfirmation is the operator's decision plus the target they saw. expectToVersion is present only
// when the plan named a well-formed target; the caller passes it to rollbackUpdate unchanged.
export interface RollbackConfirmation {
  confirmed: boolean;
  expectToVersion?: string;
}

// The plan's toVersion is a Cloudflare version id (a UUID); a recorded target is never longer than this.
// Anything else from the plan is not bound, so a malformed field degrades to the plain confirm. The id itself
// is never shown: it means nothing to an operator (the docs' version-naming rule), so the dialog names the
// release the target was applied as, and binds the id behind it.
const TARGET_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

// rollbackTargetLine is the sentence that names the target in the confirm dialog. release is the plan's
// validated toRelease, or null when no apply from this engine deployed the target (an install-time version).
// guarded is true only when the plan carried guardsTarget:true, the engine's own statement that it refuses a
// rollback whose confirmed target has moved. Only then does the line promise that refusal: an engine without
// the guard ignores expectToVersion and would deploy whatever its record names when the request arrives. A
// refusal renders in the control's status line under the rollback button, which is where the line points.
export function rollbackTargetLine(component: "engine" | "console", release: string | null, guarded: boolean): string {
  const what = release !== null ? `${component} release ${release}` : `the ${component} version that was live before the last ${component} update`;
  const named = `This puts back ${what}, the version recorded as known-good.`;
  return guarded ? `${named} If the recorded target changes before the rollback runs, nothing is deployed and the reason appears under the rollback button.` : named;
}

// confirmEngineRollback reads the rollback plan (best-effort) then opens the danger confirm the rollback
// surfaces use, naming the target when the plan resolved one and adding the paired line ONLY when the plan says
// paired:true. `components` mirrors the caller's own rollback call shape (omitted for the standalone legacy
// route, ["engine"] or ["console"] for the per-component route), so the plan read describes the same target
// the real rollback would.
export async function confirmEngineRollback(
  engine: EngineClient,
  opts: { title: string; body: string; components?: UpdateComponentId[] },
): Promise<RollbackConfirmation> {
  let paired = false;
  let target: string | undefined;
  let release: string | null = null;
  let guarded = false;
  try {
    const plan = await engine.rollbackPlan(opts.components);
    paired = plan.paired === true;
    if (plan.outcome === "dry-run" && typeof plan.toVersion === "string" && TARGET_RE.test(plan.toVersion)) {
      target = plan.toVersion;
      release = validReleaseVersion(plan.toRelease);
      guarded = plan.guardsTarget === true;
    }
  } catch {
    // No plan available (an older engine, or a transient fault): proceed with the plain confirm below, never
    // a blocker and never a surfaced error for a read that exists purely to add caution.
    paired = false;
    target = undefined;
    release = null;
    guarded = false;
  }
  const component = opts.components?.length === 1 && opts.components[0] === "console" ? "console" : "engine";
  const lines: HTMLElement[] = [h("p", { style: "color:var(--text)" }, opts.body)];
  if (target !== undefined) lines.push(h("p", { style: "color:var(--text);margin-top:var(--space-2)" }, rollbackTargetLine(component, release, guarded)));
  if (paired) lines.push(h("p", { style: "color:var(--text);margin-top:var(--space-2)" }, PAIRED_ROLLBACK_LINE));
  const bodyNode = lines.length === 1 ? opts.body : h("div", ...lines);
  const confirmed = await confirmModal({ title: opts.title, body: bodyNode, confirmLabel: "Roll back", variant: "danger" });
  return confirmed && target !== undefined ? { confirmed, expectToVersion: target } : { confirmed };
}
