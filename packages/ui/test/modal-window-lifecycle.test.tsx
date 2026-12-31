import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { themeFor } from '../src/theme/tokens';
import type { ModalWindowProps } from '../src/components/ModalWindow';

interface EffectRecord {
  readonly deps?: readonly unknown[];
  readonly cleanup?: () => void;
}

interface HookRuntime {
  index: number;
  slots: unknown[];
  effects: Map<number, EffectRecord>;
  theme: ReturnType<typeof themeFor>;
}

let runtime: HookRuntime | null = null;

function depsChanged(
  previous: readonly unknown[] | undefined,
  next: readonly unknown[] | undefined,
): boolean {
  if (previous === undefined || next === undefined) return true;
  if (previous.length !== next.length) return true;
  return previous.some((value, index) => !Object.is(value, next[index]));
}

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    useRef: <T,>(initial: T) => {
      if (!runtime) return actual.useRef(initial);
      const hook = runtime;
      const slot = hook.index++;
      if (!(slot in hook.slots)) hook.slots[slot] = { current: initial };
      return hook.slots[slot] as { current: T };
    },
    useEffect: (effect: () => void | (() => void), deps?: readonly unknown[]) => {
      if (!runtime) return actual.useEffect(effect, deps);
      const hook = runtime;
      const slot = hook.index++;
      const previous = hook.effects.get(slot);
      if (previous && !depsChanged(previous.deps, deps)) return;
      previous?.cleanup?.();
      const cleanup = effect();
      hook.effects.set(slot, {
        deps,
        cleanup: typeof cleanup === 'function' ? cleanup : undefined,
      });
    },
    useContext: <T,>(context: T) => {
      if (!runtime) return actual.useContext(context as never);
      return runtime.theme as unknown as T;
    },
  };
});

const backHandlers = new Set<() => boolean>();
const documentListeners = new Map<string, Set<(event: unknown) => void>>();
const documentStub = {
  activeElement: null as unknown,
  addEventListener: (type: string, handler: (event: unknown) => void) => {
    const set = documentListeners.get(type) ?? new Set();
    set.add(handler);
    documentListeners.set(type, set);
  },
  removeEventListener: (type: string, handler: (event: unknown) => void) => {
    documentListeners.get(type)?.delete(handler);
  },
};

vi.mock('react-native', async () => {
  const React = await import('react');
  interface MockProps {
    children?: import('react').ReactNode;
    testID?: string;
  }
  const View = ({ children, testID }: MockProps) =>
    React.createElement('div', { 'data-testid': testID }, children);
  const Text = ({ children }: MockProps) => React.createElement('span', null, children);
  const Pressable = ({ children }: MockProps) =>
    React.createElement('button', null, children);
  const ScrollView = ({ children }: MockProps) =>
    React.createElement('div', null, children);
  const SafeAreaView = ({ children }: MockProps) =>
    React.createElement('div', null, children);
  const KeyboardAvoidingView = ({ children }: MockProps) =>
    React.createElement('div', null, children);
  return {
    View,
    Text,
    Pressable,
    ScrollView,
    SafeAreaView,
    KeyboardAvoidingView,
    Platform: { OS: 'web' },
    BackHandler: {
      addEventListener: (_type: string, handler: () => boolean) => {
        backHandlers.add(handler);
        return { remove: () => backHandlers.delete(handler) };
      },
    },
    AccessibilityInfo: { setAccessibilityFocus: () => undefined },
    findNodeHandle: () => 1,
  };
});

const { ModalWindow } = await import('../src/components/ModalWindow');

function resetRuntime(): void {
  runtime?.effects.forEach((record) => record.cleanup?.());
  runtime = null;
  backHandlers.clear();
  documentListeners.clear();
  documentStub.activeElement = null;
}

function beginRender(): void {
  runtime = {
    index: 0,
    slots: [],
    effects: new Map(),
    theme: themeFor('driver', 'dark'),
  };
}

function renderModal(props: Partial<ModalWindowProps> = {}): string {
  beginRender();
  return renderToStaticMarkup(
    <ModalWindow
      open
      onDismiss={() => undefined}
      title="Confirm action"
      testID="modal-window"
      {...props}
    >
      <span>Body</span>
    </ModalWindow>,
  );
}

function fireDocumentKey(key: string, extra: Record<string, unknown> = {}): {
  readonly prevented: boolean;
} {
  let prevented = false;
  const event = {
    key,
    shiftKey: false,
    preventDefault: () => {
      prevented = true;
    },
    ...extra,
  };
  for (const handler of documentListeners.get('keydown') ?? []) handler(event);
  return { prevented };
}

afterEach(() => {
  resetRuntime();
  vi.unstubAllGlobals();
});

describe('ModalWindow lifecycle wiring', () => {
  it('focuses the initial target on open and restores the trigger focus after close', () => {
    const initialFocus = { focus: vi.fn() };
    const previousTrigger = { isConnected: true, focus: vi.fn() };
    documentStub.activeElement = previousTrigger;
    vi.stubGlobal('document', documentStub);
    renderModal({ initialFocusRef: { current: initialFocus } });
    expect(initialFocus.focus).toHaveBeenCalledTimes(1);
    expect(previousTrigger.focus).not.toHaveBeenCalled();

    resetRuntime();
    expect(previousTrigger.focus).toHaveBeenCalledTimes(1);
  });

  it('skips focus restore when the trigger disappeared after confirm', () => {
    const initialFocus = { focus: vi.fn() };
    const previousTrigger = { isConnected: false, focus: vi.fn() };
    documentStub.activeElement = previousTrigger;
    vi.stubGlobal('document', documentStub);
    renderModal({ initialFocusRef: { current: initialFocus } });
    resetRuntime();
    expect(previousTrigger.focus).not.toHaveBeenCalled();
  });

  it('dismisses on Escape and Android back unless busy/locked', () => {
    vi.stubGlobal('document', documentStub);
    const onDismiss = vi.fn();
    const initialFocus = { focus: vi.fn() };
    renderModal({ onDismiss, initialFocusRef: { current: initialFocus } });
    expect(backHandlers.size).toBe(1);
    for (const handler of backHandlers) expect(handler()).toBe(true);
    expect(onDismiss).toHaveBeenCalledTimes(1);
    fireDocumentKey('Escape');
    expect(onDismiss).toHaveBeenCalledTimes(2);
    fireDocumentKey('Enter');
    expect(onDismiss).toHaveBeenCalledTimes(2);

    resetRuntime();
    const lockedDismiss = vi.fn();
    renderModal({
      onDismiss: lockedDismiss,
      dismissDisabled: true,
      initialFocusRef: { current: { focus: () => undefined } },
    });
    for (const handler of backHandlers) expect(handler()).toBe(true);
    fireDocumentKey('Escape');
    expect(lockedDismiss).not.toHaveBeenCalled();
  });

});
