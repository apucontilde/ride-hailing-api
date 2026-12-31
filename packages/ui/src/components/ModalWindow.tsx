import { useEffect, useRef, type ReactNode } from 'react';
import {
  AccessibilityInfo,
  BackHandler,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  SafeAreaView,
  ScrollView,
  Text,
  View,
  findNodeHandle,
} from 'react-native';
import { useTheme } from '../theme/TokenProvider';
import { bodyText } from '../theme/style';
import type { Density, TokenMode } from '../theme/types';
import { SectionHeader } from './SectionHeader';
import {
  focusableElementsWithin,
  isFocusableRef,
  isModalDismissKey,
  nextTrapFocusIndex,
  resolveModalWindowTestIDs,
  shouldDismissModal,
  type ModalWindowTestIDs,
} from './modalWindowModel';

export interface ModalWindowProps {
  /** Mounted only while true; dismissing/backdrop/Escape/back are disabled while `dismissDisabled`. */
  readonly open: boolean;
  readonly onDismiss: () => void;
  /** Busy/locked state: blocks backdrop, Escape, Android back and focus-trap escape. */
  readonly dismissDisabled?: boolean;
  readonly title: string;
  readonly eyebrow?: string;
  readonly description?: string;
  readonly children: ReactNode;
  /** Hidden polite live-region announcement for errors/success copy. */
  readonly liveMessage?: string;
  /** Accessible label for the dismiss backdrop; supplied by the owning app. */
  readonly scrimLabel?: string;
  /** Prefer a specific host focus target on open (e.g. an input or primary action). */
  readonly initialFocusRef?: { readonly current?: unknown };
  readonly testID?: string;
  readonly testIDs?: ModalWindowTestIDs;
  readonly density?: Density;
  readonly textScale?: number;
  readonly mode?: TokenMode;
}

type HostFocusable = { focus?: () => void; isConnected?: boolean };

function focusHost(node: unknown): boolean {
  if (!node || typeof node !== 'object') return false;
  const focus = (node as HostFocusable).focus;
  if (typeof focus !== 'function') return false;
  focus.call(node);
  return true;
}

function focusNative(node: unknown): void {
  if (node === undefined || node === null) return;
  if (typeof findNodeHandle === 'function' && typeof AccessibilityInfo?.setAccessibilityFocus === 'function') {
    try {
      const handle = findNodeHandle(node as never);
      if (handle !== null && handle !== undefined) {
        AccessibilityInfo.setAccessibilityFocus(handle);
      }
    } catch {
      // Best-effort accessibility focus; never block the modal.
    }
  }
}

/**
 * Generic role-agnostic modal/window primitive: token-only scrim, dialog
 * semantics, initial focus + Tab focus trap/restore, Escape/Android back/
 * backdrop dismiss (locked while busy), polite live region, safe-area/keyboard
 * avoidance and scrollable content at 200% text. Copy/selectors come from props.
 */
export function ModalWindow({
  open,
  onDismiss,
  dismissDisabled = false,
  title,
  eyebrow,
  description,
  children,
  liveMessage,
  scrimLabel,
  initialFocusRef,
  testID,
  testIDs,
  density = 'comfortable',
  textScale = 1,
  mode,
}: ModalWindowProps) {
  const theme = useTheme(mode);
  const resolved = resolveModalWindowTestIDs(testID, testIDs);
  const dialogRef = useRef<unknown>(null);
  const previousFocusRef = useRef<unknown>(null);
  const dismissDisabledRef = useRef(dismissDisabled);
  dismissDisabledRef.current = dismissDisabled;
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;

  useEffect(() => {
    if (!open) return undefined;
    const doc = typeof document === 'undefined' ? undefined : document;
    const previous = doc?.activeElement ?? null;
    previousFocusRef.current = previous;

    const root = dialogRef.current;
    const initial = initialFocusRef?.current;
    if (isFocusableRef(initial)) {
      initial.focus();
    } else {
      const focusables = focusableElementsWithin(root);
      const target = focusables[0];
      if (!target || !focusHost(target)) {
        if (!focusHost(root)) focusNative(root);
      }
    }

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (isModalDismissKey(event.key)) {
        if (shouldDismissModal(dismissDisabledRef.current)) {
          event.preventDefault?.();
          onDismissRef.current();
        }
        return;
      }
      if (event.key !== 'Tab') return;
      const focusables = focusableElementsWithin(dialogRef.current);
      const count = focusables.length;
      if (count === 0) {
        event.preventDefault?.();
        return;
      }
      const active = doc?.activeElement ?? null;
      const currentIndex = focusables.findIndex((entry) => entry === active);
      const nextIndex = nextTrapFocusIndex(currentIndex, count, event.shiftKey === true);
      if (nextIndex !== undefined) {
        event.preventDefault?.();
        focusHost(focusables[nextIndex]);
      }
    };

    doc?.addEventListener?.('keydown', handleKeyDown as EventListener);
    let backSubscription: { remove?: () => void } | undefined;
    if (typeof BackHandler?.addEventListener === 'function') {
      backSubscription = BackHandler.addEventListener('hardwareBackPress', () => {
        if (shouldDismissModal(dismissDisabledRef.current)) onDismissRef.current();
        return true;
      });
    }

    return () => {
      doc?.removeEventListener?.('keydown', handleKeyDown as EventListener);
      backSubscription?.remove?.();
      const previousTarget = previousFocusRef.current as HostFocusable | null;
      // The trigger may disappear after confirm/refresh; only restore if it is
      // still attached to the document.
      if (previousTarget && previousTarget.isConnected !== false) {
        focusHost(previousTarget);
      }
      previousFocusRef.current = null;
    };
  }, [open, initialFocusRef]);

  if (!open) return null;

  const backdrop = {
    position: 'absolute' as const,
    top: 0,
    bottom: 0,
    left: 0,
    right: 0,
    backgroundColor: theme.color.bg,
    opacity: 0.72,
  };

  return (
    <View
      testID={resolved.root}
      style={{
        position: 'absolute',
        top: 0,
        bottom: 0,
        left: 0,
        right: 0,
        zIndex: 30,
      }}
    >
      <Pressable
        testID={resolved.scrim}
        accessibilityRole="button"
        accessibilityLabel={scrimLabel}
        accessibilityState={{ disabled: dismissDisabled }}
        disabled={dismissDisabled}
        onPress={() => {
          if (shouldDismissModal(dismissDisabled)) onDismiss();
        }}
        style={backdrop}
      />
      <SafeAreaView style={{ flex: 1 }}>
        <KeyboardAvoidingView
          behavior={Platform?.OS === 'ios' ? 'padding' : 'height'}
          style={{ flex: 1 }}
        >
          <ScrollView
            style={{ flex: 1 }}
            contentContainerStyle={{
              flexGrow: 1,
              justifyContent: 'center',
              padding: theme.space[3],
            }}
            keyboardShouldPersistTaps="handled"
          >
            <View
              ref={dialogRef}
              testID={resolved.dialog}
              role="dialog"
              aria-modal={true}
              accessibilityViewIsModal
              accessibilityLabel={title}
              tabIndex={-1}
              style={{
                backgroundColor: theme.color.surface,
                borderColor: theme.color.line,
                borderWidth: theme.border.width,
                borderRadius: theme.radius.lg,
                padding: density === 'compact' ? theme.space[3] : theme.space[4],
                gap: theme.space[3],
              }}
            >
              <SectionHeader
                title={title}
                eyebrow={eyebrow}
                density={density}
                mode={mode}
                textScale={textScale}
              />
              {description ? (
                <Text
                  style={{
                    color: theme.color.muted,
                    ...bodyText(theme),
                    fontSize: theme.font.body * textScale,
                  }}
                >
                  {description}
                </Text>
              ) : null}
              {liveMessage ? (
                <View
                  testID={resolved.liveRegion}
                  accessible
                  accessibilityLiveRegion="polite"
                  accessibilityLabel={liveMessage}
                  style={{ position: 'absolute', width: 0, height: 0, opacity: 0 }}
                >
                  <Text
                    accessibilityLiveRegion="polite"
                    style={{ color: theme.color.fg, fontSize: theme.font.meta * textScale }}
                  >
                    {liveMessage}
                  </Text>
                </View>
              ) : null}
              {children}
            </View>
          </ScrollView>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </View>
  );
}
