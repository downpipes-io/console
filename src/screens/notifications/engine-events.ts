// Which alert events the connected engine accepts in a rule.
//
// An engine refuses a rule that names an event it does not know ("unknown event"), so the rule form offers an
// event only when the engine reports a release that knows it. EVENT_MIN_ENGINE lists the events first offered
// after the oldest engine release the console supports (0.3.9); every other event is known to all of them.

import type { NotifyEvent } from "../../api.ts";

// update-unconfirmed: raised by engine 0.3.11 when it cannot confirm an update it kept.
export const EVENT_MIN_ENGINE: Readonly<Partial<Record<NotifyEvent, string>>> = {
  "update-unconfirmed": "0.3.11",
};

// releaseParts reads the leading X.Y.Z of an engine release string, or null when it carries none (an engine that
// does not report its version, or a build label).
function releaseParts(v: string | null | undefined): [number, number, number] | null {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(v ?? "");
  return m === null ? null : [Number(m[1]), Number(m[2]), Number(m[3])];
}

// engineKnowsEvent answers whether an engine at engineVersion accepts the event. An event with no entry in
// EVENT_MIN_ENGINE is known to every supported engine. When the engine's release cannot be read the answer is
// no: the console offers only the events it knows the connected engine accepts.
export function engineKnowsEvent(event: NotifyEvent, engineVersion: string | null | undefined): boolean {
  const min = EVENT_MIN_ENGINE[event];
  if (min === undefined) return true;
  const have = releaseParts(engineVersion);
  const need = releaseParts(min);
  if (need === null) return true;
  if (have === null) return false;
  for (let i = 0; i < 3; i++) {
    if (have[i] !== need[i]) return (have[i] as number) > (need[i] as number);
  }
  return true;
}

// restrictEventsToEngine shows each event row the connected engine accepts and hides the rest. It is idempotent,
// so the form calls it with no release first (rows for newer events start hidden) and again when the engine
// reports its release. A rule that already names an event keeps its row, so an edit never drops a selection.
export function restrictEventsToEngine(
  checks: ReadonlyArray<{ def: { event: NotifyEvent }; checkbox: { el: { hidden: boolean | string } } }>,
  existing: { events: "all" | NotifyEvent[] } | null,
  engineVersion: string | null | undefined,
): void {
  const named: ReadonlyArray<NotifyEvent> = existing !== null && existing.events !== "all" ? existing.events : [];
  for (const ec of checks) {
    ec.checkbox.el.hidden = !(engineKnowsEvent(ec.def.event, engineVersion) || named.includes(ec.def.event));
  }
}
