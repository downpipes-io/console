// The one place a resolved screen is rendered and mounted into the shell's main region.
//
// A render can navigate: a screen that cannot render (no engine connected, or a bookmark to a retired
// route) asks the router to go elsewhere from inside its own render(), and the router resolves that
// target at once, painting the target screen. The page the first render then returns belongs to a route
// the operator has already left, so mounting it would cover the screen they were sent to. paintScreen
// therefore reads the router's resolution count before and after render() and mounts nothing when it
// moved: the screen on display is the one the later resolution painted.

import type { Router } from "./router.ts";
import type { Shell } from "../shell/app-shell.ts";
import type { Screen, ScreenContext } from "../screens/common.ts";

/**
 * Render `screen` and mount it. Returns true when it was mounted, false when its render navigated
 * elsewhere and so was not. A thrown error (a 401) propagates to the caller untouched.
 */
export function paintScreen(
  router: Pick<Router, "resolutionCount">,
  shell: Pick<Shell, "setTitle" | "setMain">,
  screen: Screen,
  ctx: ScreenContext,
  renderOpts?: { quiet?: boolean },
): boolean {
  const before = router.resolutionCount();
  const node = screen.render(ctx);
  if (router.resolutionCount() !== before) return false;
  if (!renderOpts?.quiet) shell.setTitle(screen.title);
  shell.setMain(node, screen.measure, renderOpts);
  return true;
}
