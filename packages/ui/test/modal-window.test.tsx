import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { TokenProvider } from '../src/theme/TokenProvider';
import { themeFor, type TokenMode } from '../src/theme/tokens';
import { ModalWindow } from '../src/components/ModalWindow';
import {
  MODAL_FOCUSABLE_SELECTOR,
  focusableElementsWithin,
  isFocusableRef,
  isModalDismissKey,
  nextTrapFocusIndex,
  resolveModalWindowTestIDs,
  shouldDismissModal,
} from '../src/components/modalWindowModel';
import modalMeta, { Busy, Open, TextScale200 } from '../src/components/ModalWindow.stories';

(globalThis as { React?: typeof React }).React = React;

vi.mock('../src/icons/Icon', async () => {
  const ReactModule = await import('react');
  return {
    ICON_NAMES: ['alert-circle', 'check', 'refresh'],
    Icon: ({ name }: { name?: string }) =>
      ReactModule.createElement('span', { 'data-icon': name }),
    carIconWidthForHeight: (height: number) => Math.round(height * (120 / 84)),
  };
});

vi.mock('react-native', async () => {
  const ReactModule = await import('react');
  type StyleValue =
    | Record<string, unknown>
    | readonly unknown[]
    | ((state: { pressed: boolean }) => unknown)
    | undefined;

  function flattenStyle(style: StyleValue): Record<string, unknown> {
    if (Array.isArray(style)) {
      return style.reduce<Record<string, unknown>>(
        (acc, item) => ({ ...acc, ...flattenStyle(item as StyleValue) }),
        {},
      );
    }
    if (typeof style === 'function') return flattenStyle(style({ pressed: false }) as StyleValue);
    if (style && typeof style === 'object') return style as Record<string, unknown>;
    return {};
  }

  function styleAttrs(style: StyleValue): Record<string, string> {
    const attrs: Record<string, string> = {};
    for (const [key, value] of Object.entries(flattenStyle(style))) {
      if (typeof value === 'number' || typeof value === 'string') {
        attrs[`data-style-${key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`] = String(value);
      }
    }
    return attrs;
  }

  interface MockProps {
    children?: React.ReactNode;
    testID?: string;
    accessibilityLabel?: string;
    accessibilityRole?: string;
    accessibilityLiveRegion?: string;
    accessibilityHint?: string;
    accessibilityViewIsModal?: boolean;
    accessibilityState?: { disabled?: boolean; busy?: boolean; selected?: boolean };
    accessible?: boolean;
    disabled?: boolean;
    style?: StyleValue;
    role?: string;
    'aria-modal'?: boolean;
    tabIndex?: number;
    [key: string]: unknown;
  }

  function baseAttrs(props: MockProps): Record<string, unknown> {
    const attrs: Record<string, unknown> = { ...styleAttrs(props.style) };
    if (props.testID) attrs['data-testid'] = props.testID;
    if (props.accessibilityLabel) attrs['aria-label'] = props.accessibilityLabel;
    if (props.accessibilityRole) attrs.role = props.accessibilityRole;
    if (props.role) attrs.role = props.role;
    if (props['aria-modal'] !== undefined) attrs['aria-modal'] = String(Boolean(props['aria-modal']));
    if (props.accessibilityLiveRegion) attrs['aria-live'] = props.accessibilityLiveRegion;
    if (props.accessibilityState?.disabled !== undefined) {
      attrs['data-disabled'] = String(Boolean(props.accessibilityState.disabled));
    }
    if (props.disabled !== undefined) attrs['data-disabled'] = String(Boolean(props.disabled));
    if (props.accessibilityViewIsModal !== undefined) {
      attrs['data-modal'] = String(Boolean(props.accessibilityViewIsModal));
    }
    if (props.accessible !== undefined) attrs['data-accessible'] = String(Boolean(props.accessible));
    if (props.tabIndex !== undefined) attrs.tabIndex = String(props.tabIndex);
    return attrs;
  }

  const View = ({ children, ...props }: MockProps) =>
    ReactModule.createElement('div', baseAttrs(props), children);
  const Text = ({ children, ...props }: MockProps) =>
    ReactModule.createElement('span', baseAttrs(props), children);
  const Pressable = ({ children, ...props }: MockProps) =>
    ReactModule.createElement(
      props.accessibilityRole === 'button' ? 'button' : 'div',
      { ...baseAttrs(props), 'data-interactive': 'true' },
      children,
    );
  const ScrollView = ({ children, ...props }: MockProps) =>
    ReactModule.createElement('div', { ...baseAttrs(props), 'data-scroll': 'true' }, children);
  const SafeAreaView = ({ children, ...props }: MockProps) =>
    ReactModule.createElement('div', { ...baseAttrs(props), 'data-safe-area': 'true' }, children);
  const KeyboardAvoidingView = ({ children, ...props }: MockProps) =>
    ReactModule.createElement('div', { ...baseAttrs(props), 'data-keyboard-avoiding': 'true' }, children);

  return {
    View,
    Text,
    Pressable,
    ScrollView,
    SafeAreaView,
    KeyboardAvoidingView,
    Platform: { OS: 'web' },
    BackHandler: { addEventListener: () => ({ remove: () => undefined }) },
    AccessibilityInfo: { setAccessibilityFocus: () => undefined },
    findNodeHandle: () => 1,
  };
});

interface ParsedTag {
  readonly tag: string;
  readonly attrs: Readonly<Record<string, string>>;
}

function parseTags(html: string): ParsedTag[] {
  const tags: ParsedTag[] = [];
  const tagRe = /<([a-zA-Z0-9]+)([^>]*)>/g;
  let match: RegExpExecArray | null;
  while ((match = tagRe.exec(html)) !== null) {
    const attrs: Record<string, string> = {};
    const attrRe = /([a-zA-Z0-9:-]+)="([^"]*)"/g;
    let attrMatch: RegExpExecArray | null;
    const attributeText = match[2] ?? '';
    while ((attrMatch = attrRe.exec(attributeText)) !== null) {
      attrs[attrMatch[1] ?? ''] = (attrMatch[2] ?? '')
        .replaceAll('&quot;', '"')
        .replaceAll('&amp;', '&')
        .replaceAll('&#x27;', "'");
    }
    tags.push({ tag: match[1] ?? '', attrs });
  }
  return tags;
}

function findTag(tags: readonly ParsedTag[], testID: string): ParsedTag {
  const tag = tags.find((candidate) => candidate.attrs['data-testid'] === testID);
  expect(tag, `missing testID ${testID}`).toBeDefined();
  return tag as ParsedTag;
}

function renderModal(
  props: Partial<React.ComponentProps<typeof ModalWindow>> = {},
  mode: TokenMode = 'driver',
  appearance: 'light' | 'dark' = 'dark',
): string {
  return renderToStaticMarkup(
    <TokenProvider mode={mode} appearance={appearance}>
      <ModalWindow
        open
        onDismiss={() => undefined}
        title="Confirm action"
        scrimLabel="Dismiss"
        testID="modal-window"
        {...props}
      >
        <span>Body</span>
      </ModalWindow>
    </TokenProvider>,
  );
}

function numericAttr(tag: ParsedTag, attr: string): number {
  const value = Number.parseFloat(tag.attrs[attr] ?? '');
  return Number.isFinite(value) ? value : 0;
}

const StoryComponent = (modalMeta as {
  readonly component?: React.ComponentType<Record<string, unknown>>;
}).component;

function renderStory(
  story: { readonly args?: Record<string, unknown> },
  mode: TokenMode = 'driver',
  appearance: 'light' | 'dark' = 'dark',
): string {
  expect(StoryComponent).toBeDefined();
  if (!StoryComponent) throw new Error('Story meta component missing');
  return renderToStaticMarkup(
    <TokenProvider mode={mode} appearance={appearance}>
      <StoryComponent {...(story.args ?? {})} />
    </TokenProvider>,
  );
}

describe('shared ModalWindow primitive', () => {
  it('renders nothing while closed', () => {
    const html = renderModal({ open: false });
    expect(html).not.toContain('data-testid="modal-window"');
    expect(html).not.toContain('role="dialog"');
  });

  it('renders token-only scrim, dialog semantics, safe-area/keyboard/scroll wrappers and live region', () => {
    const html = renderModal({ liveMessage: 'Could not save.' });
    const tags = parseTags(html);
    const root = findTag(tags, 'modal-window');
    expect(root.attrs['data-style-position']).toBe('absolute');

    const scrim = findTag(tags, 'modal-window-scrim');
    expect(scrim.tag).toBe('button');
    expect(scrim.attrs['aria-label']).toBe('Dismiss');
    expect(scrim.attrs.role).toBe('button');
    expect(scrim.attrs['data-style-position']).toBe('absolute');
    // Token-only scrim: background is a resolved theme token, never a raw literal.
    expect(scrim.attrs['data-style-background-color']).toBe(themeFor('driver', 'dark').color.bg);

    const dialog = findTag(tags, 'modal-window-dialog');
    expect(dialog.attrs.role).toBe('dialog');
    expect(dialog.attrs['aria-modal']).toBe('true');
    expect(dialog.attrs['data-modal']).toBe('true');
    expect(dialog.attrs['aria-label']).toBe('Confirm action');

    expect(html).toContain('data-safe-area="true"');
    expect(html).toContain('data-keyboard-avoiding="true"');
    expect(html).toContain('data-scroll="true"');
    expect(html).toContain('Confirm action');
    const live = findTag(tags, 'modal-window-live-region');
    expect(live.attrs['aria-live']).toBe('polite');
    expect(live.attrs['aria-label']).toBe('Could not save.');
  });

  it('locks backdrop dismissal while busy/locked and keeps live errors polite', () => {
    const busy = renderModal({ dismissDisabled: true });
    const scrim = findTag(parseTags(busy), 'modal-window-scrim');
    expect(scrim.attrs['data-disabled']).toBe('true');
  });

  it('scales title/description and scrolls at 200% text in both modes', () => {
    for (const mode of ['rider', 'driver'] as const) {
      for (const appearance of ['light', 'dark'] as const) {
        const base = renderModal({ title: 'Confirm action', description: 'Details' }, mode, appearance);
        const scaled = renderModal({ title: 'Confirm action', description: 'Details', textScale: 2 }, mode, appearance);
        const baseTitle = parseTags(base).find((tag) => tag.tag === 'span' && tag.attrs['data-style-font-size'] !== undefined);
        const scaledTitle = parseTags(scaled).find((tag) => tag.tag === 'span' && tag.attrs['data-style-font-size'] !== undefined);
        expect(numericAttr(scaledTitle as ParsedTag, 'data-style-font-size')).toBeGreaterThan(
          numericAttr(baseTitle as ParsedTag, 'data-style-font-size'),
        );
        expect(scaled).toContain('data-scroll="true"');
        expect(scaled).toContain('data-safe-area="true"');
      }
    }
  });

  it('keeps generic story fixtures accessible with driver 56px touch targets', () => {
    for (const story of [Open, Busy, TextScale200]) {
      for (const appearance of ['light', 'dark'] as const) {
        const html = renderStory(story, 'driver', appearance);
        const tags = parseTags(html);
        expect(findTag(tags, 'modal-window-demo')).toBeDefined();
        const interactive = tags.filter((tag) => tag.attrs['data-interactive'] === 'true'
          && !(tag.attrs['data-style-position'] === 'absolute'
            && tag.attrs['data-style-top'] === '0'
            && tag.attrs['data-style-bottom'] === '0'
            && tag.attrs['data-style-left'] === '0'
            && tag.attrs['data-style-right'] === '0'));
        expect(interactive.length).toBeGreaterThan(0);
        for (const target of interactive) {
          const height = Math.max(
            numericAttr(target, 'data-style-min-height'),
            numericAttr(target, 'data-style-height'),
          );
          expect(height).toBeGreaterThanOrEqual(56);
        }
      }
    }
    const busy = renderStory(Busy, 'driver', 'dark');
    expect(findTag(parseTags(busy), 'modal-window-demo-confirm').attrs['data-disabled']).toBe('true');
    expect(findTag(parseTags(busy), 'modal-window-demo-dismiss').attrs['data-disabled']).toBe('true');
    expect(renderStory(TextScale200, 'driver', 'dark')).toContain('Could not save. Retry.');
  });

  it('resolves role-neutral selector overrides and focus-trap helpers', () => {
    expect(resolveModalWindowTestIDs('demo-window', undefined)).toEqual({
      root: 'demo-window',
      scrim: 'demo-window-scrim',
      dialog: 'demo-window-dialog',
      liveRegion: 'demo-window-live-region',
    });
    expect(resolveModalWindowTestIDs(undefined, { root: 'custom' }).root).toBe('custom');
    expect(isModalDismissKey('Escape')).toBe(true);
    expect(isModalDismissKey('Esc')).toBe(true);
    expect(isModalDismissKey('Enter')).toBe(false);
    expect(shouldDismissModal(false)).toBe(true);
    expect(shouldDismissModal(true)).toBe(false);

    expect(nextTrapFocusIndex(0, 3, false)).toBe(1);
    expect(nextTrapFocusIndex(2, 3, false)).toBe(0);
    expect(nextTrapFocusIndex(0, 3, true)).toBe(2);
    expect(nextTrapFocusIndex(1, 3, true)).toBe(0);
    expect(nextTrapFocusIndex(-1, 3, false)).toBe(0);
    expect(nextTrapFocusIndex(-1, 3, true)).toBe(2);
    expect(nextTrapFocusIndex(0, 0, false)).toBeUndefined();

    const focused: string[] = [];
    const root = {
      querySelectorAll: (selector: string) => {
        expect(selector).toBe(MODAL_FOCUSABLE_SELECTOR);
        return [{ focus: () => focused.push('a') }, { focus: () => focused.push('b') }];
      },
    };
    const focusables = focusableElementsWithin(root);
    expect(focusables).toHaveLength(2);
    focusables[1]?.focus?.();
    expect(focused).toEqual(['b']);
    expect(focusableElementsWithin({})).toEqual([]);

    // DOM `querySelectorAll` requires its receiver; calling it unbound throws
    // `TypeError: Illegal invocation` in browsers. Model that receiver check.
    const boundRoot = {
      querySelectorAll(this: unknown, selector: string) {
        if (this !== boundRoot) throw new TypeError('Illegal invocation');
        expect(selector).toBe(MODAL_FOCUSABLE_SELECTOR);
        return [{ focus: () => focused.push('c') }];
      },
    };
    const boundFocusables = focusableElementsWithin(boundRoot);
    expect(boundFocusables).toHaveLength(1);
    boundFocusables[0]?.focus?.();
    expect(focused).toEqual(['b', 'c']);

    expect(isFocusableRef(null)).toBe(false);
    expect(isFocusableRef({ focus: () => undefined })).toBe(true);
  });
});
