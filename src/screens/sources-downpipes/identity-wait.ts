// What the create, edit and import routes show while the caller's permission is unread. It decides nothing
// about permission: a resolved identity re-renders the current screen (app.ts
// reRenderCurrentScreenForResolvedIdentity) and that render decides. This view covers the time until then,
// and the two endings that bring no re-render: a read that fails or is slow offers a retry, and a 401 goes
// to sign-in.

import { inlineRetry, sessionEnded } from "../../components/error-view.ts";
import { skeletonRows } from "../../components/feedback.ts";
import { blindGateRemedy } from "../../lib/identity-remedy.ts";
import { goSignedOut, identityRead, identityReadRunning, type IdentityRead } from "../../lib/nav.ts";

// The bound on one identity read, the same as the console's other single-read waits (the engine health
// probe and the licence claim).
const IDENTITY_WAIT_MS = 8000;

// For a read that outran the bound, after the retry is painted: a 401 from it goes to sign-in while the
// render that asked is still the current one and no later read is running to answer instead.
function onLateSignOut(read: Promise<IdentityRead>, isCurrent: () => boolean, leave: () => void): void {
  void read.then((late) => {
    if (late === "signed-out" && isCurrent() && !identityReadRunning()) leave();
  });
}

/** Fill `region` until the identity read ends. `isCurrent` is false once the render that asked is replaced. */
export function awaitIdentity(region: HTMLElement, isCurrent: () => boolean): void {
  const attempt = (fresh: boolean): void => {
    region.replaceChildren(skeletonRows(6));
    // Asked after the current task: the boot renders before it sends its own read (app.ts), and this adopts it.
    queueMicrotask(() => {
      let timer: number | undefined;
      let overran = false;
      const slow = new Promise<IdentityRead>((resolve) => {
        timer = window.setTimeout(() => {
          overran = true;
          resolve("unresolved");
        }, IDENTITY_WAIT_MS);
      });
      const read = identityRead(fresh);
      void Promise.race([read, slow]).then((outcome) => {
        window.clearTimeout(timer);
        // PAINT FIRST, THEN LEAVE: every ending replaces the loading state. A resolved identity has re-rendered
        // the screen before the read ends (app.ts), so this region is off the page, as any replaced render's
        // is: the paint shows nobody anything.
        if (outcome === "signed-out") {
          region.replaceChildren(sessionEnded(() => attempt(true)));
          if (isCurrent()) goSignedOut();
          return;
        }
        region.replaceChildren(inlineRetry({ message: blindGateRemedy(), onReload: () => attempt(true) }));
        if (overran) {
          onLateSignOut(read, isCurrent, () => {
            region.replaceChildren(sessionEnded(() => attempt(true)));
            goSignedOut();
          });
        }
      });
    });
  };
  attempt(false);
}
