/**
 * Role-agnostic modal/window contracts and focus-trap helpers. Copy and
 * selectors are supplied by the caller as props; no role branching lives here.
 */

export interface ModalWindowTestIDs {
  readonly root?: string;
  readonly scrim?: string;
  readonly dialog?: string;
  readonly liveRegion?: string;
}

export interface ResolvedModalWindowTestIDs {
  readonly root?: string;
  readonly scrim?: string;
  readonly dialog?: string;
  readonly liveRegion?: string;
}

export function resolveModalWindowTestIDs(
  prefix: string | undefined,
  overrides: ModalWindowTestIDs | undefined,
): ResolvedModalWindowTestIDs {
  const make = (suffix: string, override: string | undefined): string | undefined =>
    override ?? (prefix === undefined ? undefined : `${prefix}-${suffix}`);
  return {
    root: overrides?.root ?? prefix,
    scrim: make('scrim', overrides?.scrim),
    dialog: make('dialog', overrides?.dialog),
    liveRegion: make('live-region', overrides?.liveRegion),
  };
}

/** Web keyboard dismiss key (Escape; legacy Esc). */
export function isModalDismissKey(key: string | undefined): boolean {
  return key === 'Escape' || key === 'Esc';
}

/** Backdrop/Escape/Android back never dismiss while busy/locked. */
export function shouldDismissModal(dismissDisabled: boolean): boolean {
  return !dismissDisabled;
}

/**
 * Focus-trap traversal for Tab/Shift+Tab. `currentIndex` is -1 when focus is
 * outside the dialog. Returns undefined when there are no focusable elements.
 */
export function nextTrapFocusIndex(
  currentIndex: number,
  focusableCount: number,
  shiftKey: boolean,
): number | undefined {
  if (focusableCount <= 0) return undefined;
  if (currentIndex < 0) return shiftKey ? focusableCount - 1 : 0;
  if (currentIndex >= focusableCount) return shiftKey ? focusableCount - 1 : 0;
  if (shiftKey) return currentIndex <= 0 ? focusableCount - 1 : currentIndex - 1;
  return currentIndex >= focusableCount - 1 ? 0 : currentIndex + 1;
}

export const MODAL_FOCUSABLE_SELECTOR =
  'button, [role="button"], [tabindex]:not([tabindex="-1"]), input, textarea, select, a[href]';

type FocusableLike = {
  readonly focus?: () => void;
};

/**
 * Best-effort focusable lookup over a host/DOM node (react-native-web renders
 * View refs as DOM elements). Returns an empty list for native host handles.
 */
export function focusableElementsWithin(root: unknown): FocusableLike[] {
  if (!root || typeof root !== 'object') return [];
  const query = (root as { querySelectorAll?: unknown }).querySelectorAll;
  if (typeof query !== 'function') return [];
  // Invoke as a method: DOM methods reject an extracted/unbound call with
  // `TypeError: Illegal invocation` in browsers.
  const list = (query as (selector: string) => ArrayLike<unknown>).call(
    root,
    MODAL_FOCUSABLE_SELECTOR,
  );
  return Array.from(list).filter((entry): entry is FocusableLike =>
    typeof entry === 'object' && entry !== null);
}

export function isFocusableRef(value: unknown): value is FocusableLike & { focus: () => void } {
  return typeof value === 'object' && value !== null
    && typeof (value as { focus?: unknown }).focus === 'function';
}
