// The ADVANCED per-component disclosure for the safe-apply update card:
// apply ONE component alone, or roll ONE component back, instead of the combined release apply. It renders
// ONLY when the engine advertised components (UpdateStatus.components present); an old engine never sees
// it (the hard degradation rule). Collapsed by default, like the gradual-ramp disclosure beside it (§7a:
// clearly secondary to the one-click release apply). It collects the SAME one-shot deploy token (held only
// in the local for the call, never stored) and drives the SAME live flow as Update now, so a console-only
// apply still gets the chunk preload + the post-apply build check, and an engine-only apply still settles.

import { h } from "../../lib/dom.ts";
import { goSignedOut } from "../../lib/nav.ts";
import { isUnauthorised } from "../../lib/errors.ts";
import { field, validateForm, type Field } from "../../components/field.ts";
import { consoleVersion } from "../../lib/console-version.ts";
import { confirmModal } from "../../components/modal.ts";
import { toast } from "../../components/toast.ts";
import { canCap, capGateReason, refuseWithReason } from "../common.ts";
import {
  renderUpdateSteps,
  componentRows,
  componentLabel,
  standaloneRollbackOutcomeLine,
  consoleRollbackOutcomeLine,
  updateRefusalText,
  UPDATE_MANAGE_CAP,
  validReleaseVersion,
  type UpdateBodyEnv,
} from "./shared.ts";
import { runLiveApplyFlow } from "./update-apply-flow.ts";
import { confirmEngineRollback } from "./update-rollback-confirm.ts";
import type { EngineClient, UpdateComponentId, UpdateStatus, UpdateStatusRecord } from "../../api.ts";

// componentTokenField is the one-shot token field of the per-component actions. Its value is read into a LOCAL
// at click time, passed to the one call and never stored (the same custody as every deploy-token field here).
// The disclosure and the standalone console rollback both build it; the screen mounts only one of the two.
function componentTokenField(): Field {
  const tokenField = field({
    id: "update-component-token",
    label: "One-shot deploy token",
    type: "password",
    placeholder: "Paste your Cloudflare API token",
    hint: "The same Cloudflare API token (\"Edit Cloudflare Workers\"). If your engine binds a Secrets Store secret as a backup source, add Secrets Store edit to the token as well: the upload-version step refuses without it. Used once for the action you press, then discarded; never stored, logged, or sent to the vendor.",
    doc: { href: "https://docs.downpipes.io/operations/update-channel-applying", anchor: "what-the-operator-does" },
    autocomplete: "off",
    validate: (v) => (v.length >= 1 ? null : "Paste the deploy token to run a per-component action."),
  });
  return tokenField;
}

// takeToken reads the pasted token and empties the field in the same step, so whatever the call answers, the
// token is no longer in the page's form.
function takeToken(tokenField: Field): string {
  const token = tokenField.value();
  tokenField.control.value = "";
  return token;
}

// rollbackConfirmCopy is the confirm a per-component rollback asks for, shared by every surface that offers one.
function rollbackConfirmCopy(label: string): { title: string; body: string } {
  return {
    title: `Roll back the ${label.toLowerCase()}`,
    body: `Roll the ${label.toLowerCase()} back to its previous version? This re-deploys the prior ${label.toLowerCase()} code; your data and recovery are unaffected.`,
  };
}

// componentAdvancedSection builds the disclosure, or returns null when the engine sent no components map
// (the caller then appends nothing; nothing component-aware may render without it). Owner+compat gating is
// the caller's (it mounts this only when a live apply is offered, exactly like the ramp section).
export function componentAdvancedSection(engine: EngineClient, updates: UpdateStatus, env: UpdateBodyEnv, ownConsoleVersion: string | null): HTMLElement | null {
  const rows = componentRows(updates, ownConsoleVersion);
  if (rows.length === 0) return null;
  const { out, reload, restoreFocus } = env;

  const details = h("details", { class: "disclosure", style: "margin-top:var(--space-4)" }) as HTMLDetailsElement;
  details.appendChild(h("summary", "Advanced: update or roll back one component"));
  const inner = h("div", { class: "disclosure__body" });

  inner.appendChild(
    h(
      "p",
      { class: "field__hint" },
      "These per-component controls are for when you need to apply or roll back one component alone, and the engine still verifies each component and checks its compatibility before it applies it. Most updates do not need this.",
    ),
  );

  // One token field for whichever per-component action is pressed.
  const tokenField = componentTokenField();
  inner.appendChild(tokenField.el);

  const actions = h("div", { style: "display:flex;gap:var(--space-2);flex-wrap:wrap;align-items:center;margin-top:var(--space-3)" });
  const buttons: HTMLButtonElement[] = [];
  const setBusy = (busy: boolean): void => {
    for (const b of buttons) b.disabled = busy;
  };

  // withToken validates the field, reads the token into a local and runs the action with the buttons
  // disabled for the duration (one in-flight per-component action at a time; they share the one region).
  const withToken = (run: (token: string) => Promise<void>): void => {
    if (!validateForm([tokenField])) return;
    const token = takeToken(tokenField);
    setBusy(true);
    void run(token).finally(() => setBusy(false));
  };

  // Per-component APPLY, only for components the release actually updates (an up-to-date component would be
  // a guaranteed no-update; §7a says no dead affordance). The console's expected version rides along so a
  // console apply gets its post-apply build check.
  for (const row of rows) {
    if (row.state !== "update" || (row.id !== "engine" && row.id !== "console")) continue;
    const id = row.id as UpdateComponentId;
    const applyBtn = h("button", { "data-dp": "licence.button.apply", class: "btn btn--secondary btn--sm", type: "button" }, `Update ${row.label.toLowerCase()} only`) as HTMLButtonElement;
    applyBtn.addEventListener("click", () =>
      withToken(async (token) => {
        const expected = id === "console" ? (updates.components?.console?.recommendedVersion ?? null) : null;
        await runLiveApplyFlow({ engine, out, reload, restoreFocus }, token, [id], expected);
      }),
    );
    buttons.push(applyBtn);
    actions.appendChild(applyBtn);
  }

  // Per-component ROLLBACK for the two deployable components. The engine is the authority on whether a
  // recorded target exists (it answers no-target honestly), so both render whenever the map names the
  // component. A confirm gate mirrors the standalone rollback control: with a token pasted, one click must
  // never fire a re-deploy. The ENGINE rollback goes through the SAME paired-rollback pre-flight the
  // standalone control uses (confirmEngineRollback, best-effort, never a blocker); the CONSOLE
  // rollback needs no such pre-flight: console rollback alone is always the safe direction, no plan read.
  for (const id of ["engine", "console"] as const) {
    if (updates.components?.[id] === undefined) continue;
    const label = componentLabel(id);
    const rbBtn = h("button", { "data-dp": "licence.button.component-advanced-section", class: "btn btn--ghost btn--sm", type: "button" }, `Roll back ${label.toLowerCase()}`) as HTMLButtonElement;
    rbBtn.addEventListener("click", () => {
      if (!validateForm([tokenField])) return;
      void (async () => {
        const confirmOpts = rollbackConfirmCopy(label);
        const okToRun =
          id === "engine"
            ? await confirmEngineRollback(engine, { ...confirmOpts, components: ["engine"] })
            : await confirmModal({ ...confirmOpts, confirmLabel: "Roll back", variant: "danger" });
        if (!okToRun) return;
        withToken((token) => rollbackComponent(engine, out, token, id, reload, restoreFocus));
      })();
    });
    buttons.push(rbBtn);
    actions.appendChild(rbBtn);
  }

  inner.appendChild(actions);
  details.appendChild(inner);
  return details;
}

// consoleRollbackTarget is the console version id a console rollback would change to, or null where there is
// none. The engine's consoleRollbackTargetFrom (engine src/admin/router-updates-components.ts) takes
// lastConsole.fromVersion after these three outcomes and after "rolled-back", whose target is the version
// already running.
export function consoleRollbackTarget(updateState: UpdateStatusRecord | null): string | null {
  const last = updateState?.lastConsole;
  const outcome = last?.outcome;
  if (outcome !== "applied" && outcome !== "applied-unconfirmed" && outcome !== "rollback-failed") return null;
  const target = last?.fromVersion?.trim() ?? "";
  return target === "" ? null : target;
}

// consoleReleaseOf is the release number the engine recorded for one console version id, or null. The history
// entry of a console apply carries the id it uploaded (toVersion) beside the release it uploaded
// (recommendedVersion). A rollback's own entry carries an id there, which validReleaseVersion refuses.
export function consoleReleaseOf(updateState: UpdateStatusRecord | null, versionId: string): string | null {
  for (const entry of updateState?.history ?? []) {
    if (entry.component !== "console" || entry.toVersion !== versionId) continue;
    const release = validReleaseVersion(entry.recommendedVersion);
    if (release !== null) return release;
  }
  return null;
}

// standaloneConsoleRollback is the console rollback for when no update card is shown, and so no per-component
// disclosure: after a console update with nothing newer offered. It returns null where the engine holds no
// console target. The caller mounts it only without the card, so the screen never carries two of these buttons.
// Owner-gated like the engine route; a caller without the capability sees it refused, with the reason.
export function standaloneConsoleRollback(engine: EngineClient, updateState: UpdateStatusRecord | null, reload: () => void): HTMLElement | null {
  const target = consoleRollbackTarget(updateState);
  if (target === null) return null;
  // One release can be uploaded twice, so a recorded release that is the running one names no destination.
  const recorded = consoleReleaseOf(updateState, target);
  const release = recorded === consoleVersion() ? null : recorded;
  const canManage = canCap(UPDATE_MANAGE_CAP);

  const card = h("div", { class: "card measure", style: "margin-top:var(--space-4)" });
  card.appendChild(h("div", { class: "card__header" }, h("h3", { class: "card__title" }, "Console rollback")));
  const destination = release !== null ? `Goes back to console version ${release}.` : `Goes back to the previous console version (id ${target}).`;
  card.appendChild(h("p", { style: "color:var(--text)" }, `${destination} This re-deploys the console code only; your data and recovery are unaffected.`));
  if (!canManage) {
    card.appendChild(h("p", { class: "field__hint", style: "margin-top:var(--space-2)" }, `Rolling back the console is owner only. ${capGateReason(UPDATE_MANAGE_CAP)}`));
  }

  const tokenField = componentTokenField();
  card.appendChild(h("div", { style: "margin-top:var(--space-3)" }, tokenField.el));

  const out = h("div", { role: "status", "aria-live": "polite", style: "margin-top:var(--space-3)" });
  const button = h(
    "button",
    { "data-dp": "licence.button.standalone-console-rollback", class: "btn btn--secondary btn--sm", type: "button", style: "margin-top:var(--space-3)" },
    "Roll back console",
  ) as HTMLButtonElement;

  async function confirmThenRollback(): Promise<void> {
    if (!validateForm([tokenField])) return;
    const ok = await confirmModal({ ...rollbackConfirmCopy(componentLabel("console")), confirmLabel: "Roll back", variant: "danger" });
    if (!ok) return;
    const token = takeToken(tokenField);
    button.disabled = true;
    // A console revert re-renders nothing: its outcome and reload note stay, and focus stays in the card.
    await rollbackComponent(engine, out, token, "console", reload, () => {});
    button.disabled = false;
  }

  if (canManage) button.addEventListener("click", () => void confirmThenRollback());
  else refuseWithReason(button, capGateReason(UPDATE_MANAGE_CAP));
  card.appendChild(button);
  card.appendChild(out);
  return card;
}

// rollbackComponent runs one per-component rollback and renders the outcome into the shared region. The
// engine line keeps the canary wording (standaloneRollbackOutcomeLine); the console line speaks reload
// instead (consoleRollbackOutcomeLine). An engine revert re-renders the section (the running version
// changed); a console revert leaves the outcome + reload note standing.
async function rollbackComponent(engine: EngineClient, out: HTMLElement, token: string, id: UpdateComponentId, reload: () => void, restoreFocus: () => void): Promise<void> {
  const heading = h("p", { style: "color:var(--text)" }, `Rolling the ${componentLabel(id).toLowerCase()} back to its previous version…`);
  out.replaceChildren(heading);
  try {
    const res = await engine.rollbackUpdate(token, [id]);
    heading.textContent = id === "console" ? consoleRollbackOutcomeLine(res) : standaloneRollbackOutcomeLine(res);
    out.appendChild(renderUpdateSteps(res.steps));
    if (id === "engine" && (res.outcome === "reverted" || res.outcome === "reverted-unverified")) {
      // res.toVersion is the Cloudflare deploy id (StandaloneRollbackResult carries no plain-version field),
      // so the toast states the fact without naming a version an operator would not recognise.
      toast({ message: "Rolled back.", tone: "info" });
      reload();
      restoreFocus();
    }
  } catch (err) {
    if (isUnauthorised(err)) return goSignedOut();
    out.replaceChildren(h("p", { class: "field__error", role: "alert" }, updateRefusalText(err)));
  }
}
