import {
  useEffect,
  useReducer,
  useRef,
  type ComponentRef,
} from 'react';
import * as ReactNative from 'react-native';
import {
  BackHandler,
  Pressable,
  ScrollView,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { ErrorRow, bodyText, headingText, metaText, useTheme } from '@poc/ui';
import { useTextScale } from '../a11y/textScale';
import { PaymentMethodOptionRow } from '../payments/PaymentMethodOptionRow';
import {
  AUTO_REQUEST_PAYMENT_SELECTION,
  CASH_REQUEST_PAYMENT_SELECTION,
  PAYMENT_DEFAULT_BADGE_LABEL,
  initialRequestPaymentMenuState,
  requestPaymentMenuOptions,
  requestPaymentMenuReducer,
  resolveRequestPayment,
  type RequestPaymentSelection,
  type RiderPaymentMethodView,
} from '../payments/payments';

export interface RequestPaymentControlProps {
  readonly selection: RequestPaymentSelection;
  readonly methods: readonly RiderPaymentMethodView[];
  readonly loading: boolean;
  readonly error?: string | undefined;
  readonly onSelect: (selection: RequestPaymentSelection) => void;
  readonly onRetry?: (() => void) | undefined;
  /** Static-render/story helper; the live control always starts collapsed. */
  readonly initialOpen?: boolean | undefined;
}

function sameSelection(left: RequestPaymentSelection, right: RequestPaymentSelection): boolean {
  if (left.kind !== right.kind) return false;
  if (left.kind === 'method' && right.kind === 'method') return left.id === right.id;
  return true;
}

/**
 * Controlled request-payment summary + inline dropdown. Collapsed state shows
 * only the resolved option (+ derived/server Default marker); the menu mounts
 * only while open and lists Cash first, then server-ordered saved methods.
 */
export function RequestPaymentControl({
  selection,
  methods,
  loading,
  error,
  onSelect,
  onRetry,
  initialOpen = false,
}: RequestPaymentControlProps) {
  const theme = useTheme();
  const textScale = useTextScale();
  const { height, width } = useWindowDimensions();
  const selectedRef = useRef<ComponentRef<typeof Pressable> | null>(null);
  const [menu, dispatch] = useReducer(
    requestPaymentMenuReducer,
    selection,
    (initialSelection) => {
      const base = initialRequestPaymentMenuState(initialSelection);
      return initialOpen && !loading && error === undefined
        ? requestPaymentMenuReducer(base, { type: 'open' })
        : base;
    },
  );

  const errorMessage = typeof error === 'string' && error.trim().length > 0 ? error : undefined;
  const resolved = resolveRequestPayment(selection, methods, {
    loading,
    error: errorMessage,
  });
  const disabled = loading || errorMessage !== undefined || resolved === undefined;
  const menuOpen = !disabled && menu.open && resolved !== undefined;
  const options = resolved !== undefined && !loading && errorMessage === undefined
    ? requestPaymentMenuOptions(methods, selection)
    : [];
  const selectedLabel = loading
    ? 'Loading payment methods…'
    : errorMessage !== undefined
      ? 'Payment method unavailable'
      : resolved?.label ?? '';
  const selectedDefault = !loading && errorMessage === undefined && resolved?.isDefault === true;
  const accessibilityLabel = loading
    ? 'Payment method, loading'
    : errorMessage !== undefined
      ? 'Payment method unavailable'
      : `${resolved?.label ?? ''}${selectedDefault ? `, ${PAYMENT_DEFAULT_BADGE_LABEL}` : ''}`;
  const menuMaxHeight = Math.max(
    theme.size.touchMin * 4,
    Math.min(height * 0.4, theme.size.touchMin * 7),
  ) * textScale;

  useEffect(() => {
    if (!sameSelection(menu.selection, selection)) {
      dispatch({ type: 'select', selection });
    }
  }, [menu.selection, selection]);

  useEffect(() => {
    if (disabled && menu.open) {
      dispatch({ type: 'close' });
    }
  }, [disabled, menu.open]);

  useEffect(() => {
    if (!menu.open) return undefined;
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        dispatch({ type: 'dismiss', reason: 'escape' });
      }
    };
    const handlePointerDown = (event: Event): void => {
      const target = event.target as Node | null;
      if (target === null || typeof document === 'undefined') return;
      const root = document.querySelector('[data-testid="rider-request-payment"]');
      if (root !== null && target instanceof Node && root.contains(target)) return;
      dispatch({ type: 'dismiss', reason: 'outside' });
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('keydown', handleKeyDown);
      document.addEventListener('pointerdown', handlePointerDown, true);
    }
    const subscription = BackHandler?.addEventListener?.('hardwareBackPress', () => {
      dispatch({ type: 'dismiss', reason: 'back' });
      return true;
    });
    return () => {
      if (typeof document !== 'undefined') {
        document.removeEventListener('keydown', handleKeyDown);
        document.removeEventListener('pointerdown', handlePointerDown, true);
      }
      subscription?.remove?.();
    };
  }, [menu.open]);

  useEffect(() => {
    if (!menu.returnFocusToSelected) return;
    if (typeof document !== 'undefined') {
      const element = document.querySelector<HTMLElement>(
        '[data-testid="rider-request-payment-selected"]',
      );
      element?.focus?.();
    } else {
      const accessibilityInfo = (
        ReactNative as unknown as {
          AccessibilityInfo?: { setAccessibilityFocus?: (tag: number) => void };
        }
      ).AccessibilityInfo;
      const findNodeHandle = (
        ReactNative as unknown as {
          findNodeHandle?: (component: unknown) => number | null;
        }
      ).findNodeHandle;
      if (
        selectedRef.current
        && accessibilityInfo?.setAccessibilityFocus
        && findNodeHandle
      ) {
        const handle = findNodeHandle(selectedRef.current);
        if (handle !== null && handle !== undefined) {
          accessibilityInfo.setAccessibilityFocus(handle);
        }
      }
    }
    dispatch({ type: 'close' });
  }, [menu.returnFocusToSelected]);

  const choose = (nextSelection: RequestPaymentSelection): void => {
    dispatch({ type: 'select', selection: nextSelection });
    onSelect(nextSelection);
  };

  return (
    <>
      {menuOpen ? (
        <Pressable
          testID="rider-request-payment-backdrop"
          accessibilityRole="button"
          accessibilityLabel="Close payment method menu"
          onPress={() => dispatch({ type: 'dismiss', reason: 'outside' })}
          style={{
            position: 'absolute',
            top: -height,
            left: -width,
            width: width * 3,
            height: height * 3,
            zIndex: 1,
          }}
        />
      ) : null}
      <View
        testID="rider-request-payment"
        style={{ gap: theme.space[1], ...(menuOpen ? { zIndex: 2 } : {}) }}
      >
      <Text
        style={{
          color: theme.color.fg,
          ...headingText(theme),
          fontSize: theme.font.body * textScale,
        }}
      >
        Payment method
      </Text>
      <Pressable
        ref={selectedRef}
        testID="rider-request-payment-selected"
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        accessibilityState={{ expanded: menuOpen, disabled }}
        disabled={disabled}
        onPress={() => {
          if (disabled) return;
          dispatch({ type: menuOpen ? 'toggle' : 'open' });
        }}
        style={{
          minHeight: theme.size.touchMin,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: theme.space[2],
          paddingHorizontal: theme.space[2],
          paddingVertical: theme.space[2],
          backgroundColor: theme.color.surface,
          borderColor: theme.color.line,
          borderWidth: theme.border.width,
          borderRadius: theme.radius.md,
        }}
      >
        <View
          style={{
            flex: 1,
            flexDirection: 'row',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: theme.space[2],
          }}
        >
          <Text
            style={{
              color: disabled ? theme.color.muted : theme.color.fg,
              ...bodyText(theme),
              fontSize: theme.font.body * textScale,
            }}
          >
            {selectedLabel}
          </Text>
          {selectedDefault ? (
            <Text
              style={{
                color: theme.color.action,
                ...metaText(theme),
                fontSize: theme.font.meta * textScale,
              }}
            >
              {PAYMENT_DEFAULT_BADGE_LABEL}
            </Text>
          ) : null}
        </View>
      </Pressable>
      {errorMessage !== undefined && !loading ? (
        <ErrorRow
          testID="rider-request-payment-error"
          message={errorMessage}
          onRetry={onRetry}
          variant="inline"
          density="compact"
        />
      ) : null}
      {menuOpen ? (
        <ScrollView
          testID="rider-request-payment-menu"
          nestedScrollEnabled
          keyboardShouldPersistTaps="handled"
          style={{ maxHeight: menuMaxHeight }}
          contentContainerStyle={{ gap: theme.space[1] }}
        >
          {options.map((option) => (
            <PaymentMethodOptionRow
              key={option.kind === 'cash' ? 'cash' : (option.id ?? '')}
              testID={option.testID}
              label={option.label}
              detail={option.detail}
              badge={option.isDefault ? PAYMENT_DEFAULT_BADGE_LABEL : undefined}
              selected={option.selected}
              onPress={() => {
                if (option.kind === 'cash') {
                  choose(CASH_REQUEST_PAYMENT_SELECTION);
                } else if (option.id !== undefined) {
                  choose({ kind: 'method', id: option.id });
                }
              }}
            />
          ))}
        </ScrollView>
      ) : null}
      </View>
    </>
  );
}

export const DEFAULT_REQUEST_PAYMENT_SELECTION: RequestPaymentSelection =
  AUTO_REQUEST_PAYMENT_SELECTION;
