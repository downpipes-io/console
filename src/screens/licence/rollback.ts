// The standalone one-click rollback control, the first-class revert affordance. It renders in two ways:
// urgent (the hourly canary found a live-but-unverified bad version, the engine's rollbackNeeded flag) leads
// with a danger banner naming the bad version and shows prominently above the apply control; otherwise it is
// the calm standing "Roll back to the previous version" offer, available independent of any in-flight apply.
// Both call POST /admin/update/rollback (the SAFE recovery direction the engine never gates behind a second
// owner) and both collect the one-shot deploy token (held only locally for the call, never stored).

import type { EngineClient } from "../../api.ts";
import { banner } from "../../components/feedback.ts";
import { field, validateForm } from "../../components/field.ts";
import { badge } from "../../components/status.ts";
import { toast } from "../../components/toast.ts";
import { h } from "../../lib/dom.ts";
import { isUnauthorised } from "../../lib/errors.ts";
import { goSignedOut } from "../../lib/nav.ts";
import { canCap, capGateReason, refuseWithReason } from "../common.ts";
import {
  ROLLBACK_CARD_HEADING_ID,
  renderUpdateSteps,
  standaloneRollbackOutcomeLine,
  UPDATE_MANAGE_CAP,
  updateRefusalText,
  validReleaseVersion,
} from "./shared.ts";
import { confirmEngineRollback } from "./update-rollback-confirm.ts";

// RollbackControlMode discriminates the two ways the standalone rollback renders:
//   urgent:true, the hourly canary found a live-but-unverified bad version (the engine's rollbackNeeded flag):
//                  a danger banner + a prominent rollback, shown ABOVE the apply control. `info` carries the
//                  detected version + canary verdict so the banner names exactly what is wrong.
//   urgent:false, the calm standing offer: "Roll back to the previous version", available independent of any
//                  in-flight apply (when a known-good target plausibly exists; see standaloneRollbackOffered).
// Both POST /admin/update/rollback (the SAFE recovery direction the engine never gates behind a second owner);
// both collect the one-shot deploy token (so the engine can re-deploy the prior version), held only locally.
//
// The urgent variant carries WHICH incident, because there are two and they are not the same fact. The
// canary case is a version that is live and looks unhealthy; the rollback-failed case is a version the
// engine has ALREADY REJECTED and tried and failed to revert. Rendering the second under the first's
// sentence would tell the operator a canary is worried when the engine has already decided.
export type RollbackUrgentInfo =
  | { cause: "canary"; recommendedVersion: string; toVersion: string; canaryVerdict: string; at: number }
  | { cause: "rollback-failed"; onVersion: string | null; target: string | null; recommendedVersion: string | null; reason: string | null };

export type RollbackControlMode = { urgent: true; info: RollbackUrgentInfo } | { urgent: false };

// rollbackControl is the owner-gated standalone rollback (POST /admin/update/rollback): a first-class
// "Roll back to the previous version" that reverts to the recorded known-good version, INDEPENDENT of an
// in-flight apply. It is the SAFE recovery direction, so the engine needs no second owner, only the one-shot
// deploy token (collected here, held only in the local for the call, never stored). When urgent (the hourly
// canary flagged the live version unhealthy) it leads with a danger banner naming the bad version and renders
// prominently; otherwise it is the calm standing offer. The engine is the authority on whether a target exists
// (it may answer "no-target"); this control surfaces the outcome honestly via standaloneRollbackOutcomeLine.
export function rollbackControl(engine: EngineClient, mode: RollbackControlMode, reload: () => void): HTMLElement {
  const canManage = canCap(UPDATE_MANAGE_CAP);

  const card = h("div", { class: "card measure", style: "margin-top:var(--space-4)" });
  for (const el of renderRollbackIntro(mode)) card.appendChild(el);

  if (!canManage) {
    card.appendChild(h("p", { class: "field__hint", style: "margin-top:var(--space-2)" }, `Rolling back the engine is owner only. ${capGateReason(UPDATE_MANAGE_CAP)}`));
  }

  // The one-shot token field, collected exactly like the apply flow (the rollback re-deploys the prior version,
  // which needs the deploy token). Held only in the local `token` for the call; never stored.
  //
  // The Secrets Store caveat applies here as it does to the apply flow.
  // The engine's rollback first deploys the older version id (engine/src/admin/update-rollback-deploy.ts).
  // When Cloudflare refuses that with 10220, the engine uploads the older code as a new version
  // that keeps the current bindings (uploadVersion with keep_bindings), checks it, then deploys it.
  // That upload needs Secrets Store edit when the engine binds a Secrets Store secret,
  // so the token hint carries the same caveat as the apply flow's token hint.
  const tokenField = field({
    id: mode.urgent ? "update-rollback-token-urgent" : "update-rollback-token",
    label: "One-shot deploy token",
    type: "password",
    placeholder: "Paste your Cloudflare API token",
    hint: "A Cloudflare API token from the \"Edit Cloudflare Workers\" template, needed to re-deploy the previous version. If your engine binds a Secrets Store secret as a backup source, add Secrets Store edit to the token as well: the upload-version step refuses without it. Used once and discarded; never stored, never logged, never sent to the vendor.",
    doc: { href: "https://docs.downpipes.io/operations/update-channel-trust-and-rollback", anchor: "the-standalone-rollback" },
    autocomplete: "off",
    validate: (v) => (v.length >= 1 ? null : "Paste the deploy token to roll back."),
  });
  card.appendChild(h("div", { style: "margin-top:var(--space-3)" }, tokenField.el));

  const out = h("div", { role: "status", "aria-live": "polite", style: "margin-top:var(--space-3)" });

  const restoreFocus = (): void => {
    const anchor = document.getElementById(ROLLBACK_CARD_HEADING_ID);
    if (anchor instanceof HTMLElement) anchor.focus();
  };

  const rollbackBtn = h(
    "button",
    { "data-busy-label": "Rolling back\u2026", "data-dp": "licence.button.rollback", class: mode.urgent ? "btn btn--primary btn--sm" : "btn btn--secondary btn--sm", type: "button", style: "margin-top:var(--space-3)" },
    "Roll back to the previous version",
  ) as HTMLButtonElement;

  async function rollback(expectToVersion?: string): Promise<void> {
    if (!validateForm([tokenField])) return;
    const token = tokenField.value();
    rollbackBtn.disabled = true;
    rollbackBtn.textContent = "Rolling back…";
    const heading = h("p", { style: "color:var(--text)" }, "Rolling back to the previous version and verifying it…");
    out.replaceChildren(heading);
    try {
      // The confirmed target rides with the request, so the engine refuses rather than deploy a different one.
      const res = await engine.rollbackUpdate(token, undefined, expectToVersion);
      heading.textContent = standaloneRollbackOutcomeLine(res);
      out.appendChild(renderUpdateSteps(res.steps));
      if (res.outcome === "reverted" || res.outcome === "reverted-unverified") {
        // res.toVersion is the Cloudflare deploy id (StandaloneRollbackResult carries no plain-version
        // field), so the toast states the fact without naming a version an operator would not recognise.
        toast({ message: "Rolled back.", tone: "info" });
        reload();
        restoreFocus();
      }
      // already / no-target / failed: the inline line states the reason; nothing changed, so no toast/reload.
    } catch (err) {
      if (isUnauthorised(err)) return goSignedOut();
      out.replaceChildren(h("p", { class: "field__error", role: "alert" }, updateRefusalText(err)));
    } finally {
      rollbackBtn.disabled = !canManage;
      rollbackBtn.textContent = "Roll back to the previous version";
    }
  }

  // The confirm gate (the openDemoResetModal idiom): with a token already pasted, one click must
  // never fire the re-deploy. Validate first (so an empty token is caught inline, not behind a
  // modal), then a danger-variant confirm (focus lands on Cancel); nothing is sent until confirmed.
  // This control is ALWAYS an ENGINE rollback (the legacy route, no components), so it goes through the
  // rollback pre-flight: confirmEngineRollback reads the rollback plan first (best-effort, never a
  // blocker), names the target in the dialog, and adds a warning line when the engine reports the target
  // would strand the live console past its floor.
  async function confirmThenRollback(): Promise<void> {
    if (!validateForm([tokenField])) return;
    const decision = await confirmEngineRollback(engine, {
      title: "Roll back the engine",
      body: "Roll back to the previous engine version? This re-deploys the prior engine code; your data and recovery are unaffected.",
    });
    if (decision.confirmed) await rollback(decision.expectToVersion);
  }

  if (canManage) rollbackBtn.addEventListener("click", () => void confirmThenRollback());
  else refuseWithReason(rollbackBtn, capGateReason(UPDATE_MANAGE_CAP));
  card.appendChild(rollbackBtn);
  card.appendChild(out);
  return card;
}

// urgentBannerMessage builds the two urgent-lead sentences. info.toVersion/onVersion/target are the
// Cloudflare deploy ids; the plain release version (recommendedVersion, the same release onVersion
// identifies) is what an operator recognises, so each sentence names that instead, validated so a
// malformed or absent field degrades to no version rather than a guess. A rollback TARGET has no
// plain-version counterpart anywhere on the wire, so the rollback-failed sentence never names a
// destination version, only that a click here reverts it.
function urgentBannerMessage(info: RollbackUrgentInfo): string {
  if (info.cause === "rollback-failed") {
    const version = validReleaseVersion(info.recommendedVersion);
    const lead = version ? `The live version ${version} did not pass its check` : "The live version did not pass its check";
    return `${lead} and the automatic rollback did not complete, so your engine is STILL RUNNING it.${info.reason ? ` The engine recorded: ${info.reason}.` : ""} Roll back in one click here. Your data and recovery are not affected, archives are immutable and restore is out-of-band; this only reverts the engine code.`;
  }
  const version = validReleaseVersion(info.recommendedVersion);
  const lead = version ? `The hourly canary found the live version ${version} unhealthy` : "The hourly canary found the live version unhealthy";
  return `${lead} (${info.canaryVerdict}). The engine does not silently auto-deploy a rollback, so roll back to the previous version in one click here. Your data and recovery are not affected, archives are immutable and restore is out-of-band; this only reverts the engine code.`;
}

// renderRollbackIntro builds the card header (heading + status badge) and the mode-specific lead: a
// danger banner naming the bad version + canary verdict when urgent (the hourly canary flagged the
// live version unhealthy and the engine holds no deploy credential to auto-revert), or the calm
// standing-offer prose otherwise. Both reassure that data and recovery are never affected.
function renderRollbackIntro(mode: RollbackControlMode): HTMLElement[] {
  const header = h(
    "div",
    { class: "card__header" },
    // The calm heading is the short "Roll back" so it never shares an accessible name with the
    // "Roll back to the previous version" button below (two controls, one name reads as one).
    h("h3", { class: "card__title", id: ROLLBACK_CARD_HEADING_ID, tabindex: "-1" }, mode.urgent ? "Roll back the engine" : "Roll back"),
    mode.urgent ? badge("danger", "Action needed", { dot: true }) : badge("default", "Available"),
  );
  const lead = mode.urgent
    ? banner({
        tone: "danger",
        message: urgentBannerMessage(mode.info),
      })
    : h(
        "p",
        { style: "color:var(--text)" },
        "Roll back the engine to the previous version it was on before the last update. This is the safe recovery direction (the same revert the canary takes automatically), so it does not need a second owner. Your data and recovery are never affected, archives are immutable and restore is out-of-band; this only reverts the engine code.",
      );
  return [header, lead];
}
