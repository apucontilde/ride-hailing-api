import * as React from 'react';

type StyleValue =
  | Record<string, unknown>
  | readonly unknown[]
  | ((state: { pressed: boolean }) => unknown)
  | undefined;

export function flattenStyle(style: StyleValue): Record<string, unknown> {
  if (Array.isArray(style)) {
    return style.reduce<Record<string, unknown>>(
      (acc, item) => ({ ...acc, ...flattenStyle(item as StyleValue) }),
      {},
    );
  }
  if (typeof style === 'function') {
    return flattenStyle(style({ pressed: false }) as StyleValue);
  }
  if (style && typeof style === 'object') return style as Record<string, unknown>;
  return {};
}

function styleAttrs(style: StyleValue): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const [key, value] of Object.entries(flattenStyle(style))) {
    if (typeof value === 'number' || typeof value === 'string') {
      attrs[`data-style-${key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`] =
        String(value);
    }
  }
  return attrs;
}

interface MockProps {
  children?: React.ReactNode;
  testID?: string;
  accessibilityLabel?: string;
  accessibilityRole?: string;
  accessibilityHint?: string;
  accessibilityLiveRegion?: string;
  accessibilityState?: {
    selected?: boolean;
    disabled?: boolean;
    busy?: boolean;
    expanded?: boolean;
  };
  accessibilityValue?: { text?: string };
  accessibilityElementsHidden?: boolean;
  importantForAccessibility?: string;
  'aria-hidden'?: boolean;
  disabled?: boolean;
  editable?: boolean;
  value?: string;
  placeholder?: string;
  style?: StyleValue;
  pointerEvents?: string;
  [key: string]: unknown;
}

function baseAttrs(props: MockProps): Record<string, unknown> {
  const state = props.accessibilityState;
  const attrs: Record<string, unknown> = { ...styleAttrs(props.style) };
  if (props.testID) attrs['data-testid'] = props.testID;
  if (props.accessibilityLabel) attrs['aria-label'] = props.accessibilityLabel;
  if (props.accessibilityRole) attrs.role = props.accessibilityRole;
  if (props.accessibilityHint) attrs['aria-description'] = props.accessibilityHint;
  if (props.accessibilityLiveRegion) attrs['aria-live'] = props.accessibilityLiveRegion;
  if (props.accessibilityValue?.text !== undefined) {
    attrs['aria-valuetext'] = props.accessibilityValue.text;
  }
  if (state?.selected !== undefined) attrs['data-selected'] = String(Boolean(state.selected));
  if (state?.disabled !== undefined) attrs['data-disabled'] = String(Boolean(state.disabled));
  if (state?.busy !== undefined) attrs['data-busy'] = String(Boolean(state.busy));
  if (state?.expanded !== undefined) attrs['data-expanded'] = String(Boolean(state.expanded));
  if (props.disabled !== undefined) attrs['data-disabled'] = String(Boolean(props.disabled));
  if (props.pointerEvents !== undefined) attrs['data-pointer-events'] = String(props.pointerEvents);
  if (props['aria-hidden'] !== undefined) attrs['aria-hidden'] = String(Boolean(props['aria-hidden']));
  if (props.importantForAccessibility) {
    attrs['data-important-for-accessibility'] = String(props.importantForAccessibility);
  }
  if (props.accessibilityElementsHidden) {
    attrs['data-accessibility-elements-hidden'] = 'true';
  }
  return attrs;
}

export function View({
  children,
  ref: _ref,
  ...props
}: MockProps & { ref?: unknown }) {
  void _ref;
  return React.createElement('div', baseAttrs(props), children);
}

export function Text({
  children,
  ref: _ref,
  ...props
}: MockProps & { ref?: unknown }) {
  void _ref;
  return React.createElement('span', baseAttrs(props), children);
}

export function Pressable({
  children,
  ref: _ref,
  ...props
}: MockProps & { ref?: unknown }) {
  void _ref;
  const attrs = { ...baseAttrs(props), 'data-interactive': 'true' };
  const tag = props.accessibilityRole === 'button' ? 'button' : 'div';
  return React.createElement(tag, attrs, children);
}

export function TextInput(props: MockProps) {
  return React.createElement('input', {
    ...baseAttrs(props),
    'data-interactive': 'true',
    readOnly: true,
    value: props.value ?? '',
    placeholder: props.placeholder,
    disabled: props.editable === false,
  });
}

export function ScrollView({
  children,
  ref: _ref,
  ...props
}: MockProps & { ref?: unknown }) {
  void _ref;
  return React.createElement('div', { ...baseAttrs(props), 'data-scroll': 'true' }, children);
}

export function SafeAreaView({
  children,
  ref: _ref,
  ...props
}: MockProps & { ref?: unknown }) {
  void _ref;
  return React.createElement('div', { ...baseAttrs(props), 'data-safe-area': 'true' }, children);
}

export function KeyboardAvoidingView({
  children,
  ref: _ref,
  ...props
}: MockProps & { ref?: unknown }) {
  void _ref;
  return React.createElement(
    'div',
    { ...baseAttrs(props), 'data-keyboard-avoiding': 'true' },
    children,
  );
}

export const Platform = { OS: 'web' };
export const PixelRatio = { getFontScale: () => 1 };
export function useWindowDimensions() {
  return { width: 390, height: 844, fontScale: 1, scale: 1 };
}
export const BackHandler = {
  addEventListener: () => ({ remove: () => undefined }),
};
export const AccessibilityInfo = {
  setAccessibilityFocus: () => undefined,
};
export const findNodeHandle = () => null;
