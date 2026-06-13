// Phase 59: Rent Gulag — a render error boundary around the 3D duel scene.
//
// ───────────────────────────────────────────────────────────────────────────
// WHY THIS EXISTS (the freeze fix)
// ───────────────────────────────────────────────────────────────────────────
// Before Phase 59 the duel had NO error boundary anywhere. The fighter GLBs +
// the whole three/r3f scene mount behind <Suspense>, but Suspense only catches
// the PENDING (loading) state — it does NOT catch a THROW. So any runtime error
// inside DuelScene (a model that fails to decode, a three.js error, a bad
// uniform) unwound the ENTIRE React tree → the whole app went to a frozen white
// screen with no recovery. A live duel had never been browser-tested, so this
// path shipped unexercised and was a prime suspect for "we went to the gulag and
// it froze, never got to play".
//
// This boundary contains a 3D-scene throw to JUST the 3D layer: the 2D HUD +
// controls render as SIBLINGS outside it, so even in the worst case the duel
// stays usable (you still see HP/countdown and can move) instead of taking the
// board + the rest of the app down with it. It is a tiny pure-React class (NO
// three import) so it is safe to pull into the landing entry chunk.
//
// RESET: DuelLayer returns null between duels, so the boundary unmounts and each
// new duel gets a fresh boundary anyway. `resetKey` is belt-and-suspenders — a
// change to it clears a caught error in place (e.g. a new duel started without a
// full unmount), so one bad duel can never permanently disable the next.
// ───────────────────────────────────────────────────────────────────────────

import { Component, type ErrorInfo, type ReactNode } from "react";

interface DuelErrorBoundaryProps {
  children: ReactNode;
  /** Changing this value clears a previously-caught error (fresh duel). */
  resetKey?: string | number;
  /** What to render once an error is caught. Defaults to null — the 2D HUD /
   *  controls (rendered outside this boundary) keep the duel playable. */
  fallback?: ReactNode;
  /** Label for the console error so a crash is greppable in the field. */
  label?: string;
}

interface DuelErrorBoundaryState {
  hasError: boolean;
}

export class DuelErrorBoundary extends Component<
  DuelErrorBoundaryProps,
  DuelErrorBoundaryState
> {
  state: DuelErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): DuelErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // Surface the stack so a field crash is diagnosable (it would otherwise be
    // swallowed into a blank overlay). Never re-throw.
    // eslint-disable-next-line no-console
    console.error(
      `[duel] ${this.props.label ?? "DuelErrorBoundary"} caught a render error — ` +
        `degrading the 3D layer, the duel HUD stays live:`,
      error,
      info.componentStack,
    );
  }

  componentDidUpdate(prev: DuelErrorBoundaryProps): void {
    if (this.state.hasError && prev.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false });
    }
  }

  render(): ReactNode {
    if (this.state.hasError) return this.props.fallback ?? null;
    return this.props.children;
  }
}
