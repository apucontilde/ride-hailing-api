import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { themeFor } from '../src/theme/tokens';
import type { MapValueChipsProps } from '../src/components/MapValueChips';

interface EffectRecord {
  readonly deps?: readonly unknown[];
  readonly cleanup?: () => void;
}

interface HookRuntime {
  index: number;
  slots: unknown[];
  effects: Map<number, EffectRecord>;
  listeners: Set<() => void>;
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
    useState: <T,>(initial: T | (() => T)) => {
      if (!runtime) return actual.useState(initial);
      const hook = runtime;
      const slot = hook.index++;
      if (!(slot in hook.slots)) {
        hook.slots[slot] =
          typeof initial === 'function' ? (initial as () => T)() : initial;
      }
      const setState = (next: T | ((previous: T) => T)): void => {
        const previous = hook.slots[slot] as T;
        hook.slots[slot] =
          typeof next === 'function' ? (next as (previous: T) => T)(previous) : next;
      };
      return [hook.slots[slot] as T, setState] as const;
    },
    useRef: <T,>(initial: T) => {
      if (!runtime) return actual.useRef(initial);
      const hook = runtime;
      const slot = hook.index++;
      if (!(slot in hook.slots)) hook.slots[slot] = { current: initial };
      return hook.slots[slot] as { current: T };
    },
    useEffect: (
      effect: () => void | (() => void),
      deps?: readonly unknown[],
    ) => {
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
      if (!runtime) return actual.useContext(context);
      return runtime.theme as unknown as T;
    },
  };
});

const appStateListeners = new Set<(state: string) => void>();
const documentListeners = new Set<() => void>();
const documentStub = {
  visibilityState: 'visible' as 'visible' | 'hidden',
  addEventListener: (type: string, handler: () => void) => {
    if (type === 'visibilitychange') documentListeners.add(handler);
  },
  removeEventListener: (type: string, handler: () => void) => {
    if (type === 'visibilitychange') documentListeners.delete(handler);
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
  return {
    View,
    Text,
    AppState: {
      currentState: 'active',
      addEventListener: (_type: 'change', handler: (state: string) => void) => {
        appStateListeners.add(handler);
        return { remove: () => appStateListeners.delete(handler) };
      },
    },
  };
});

const { MapValueChips } = await import('../src/components/MapValueChips');

const ITEMS = ['Upfront price estimate', 'Request in a few taps', 'Track every trip'] as const;

function resetRuntime(): HookRuntime {
  runtime?.effects.forEach((record) => record.cleanup?.());
  runtime = {
    index: 0,
    slots: [],
    effects: new Map(),
    listeners: new Set(),
    theme: themeFor('rider', 'light'),
  };
  return runtime;
}

function renderChips(props: Partial<MapValueChipsProps> = {}): string {
  if (!runtime) throw new Error('Hook runtime not initialized');
  runtime.index = 0;
  const element = MapValueChips({
    testID: 'rider-login-map-chips',
    items: ITEMS,
    animate: false,
    ...props,
  });
  if (element === null) return '';
  return renderToStaticMarkup(element);
}

function unmountChips(): void {
  runtime?.effects.forEach((record) => record.cleanup?.());
  runtime = null;
}

afterEach(() => {
  unmountChips();
  appStateListeners.clear();
  documentListeners.clear();
  documentStub.visibilityState = 'visible';
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('MapValueChips component lifecycle', () => {
  it('advances with fake timers, loops, resets on item changes and clears timers on unmount', () => {
    vi.useFakeTimers();
    resetRuntime();
    expect(renderChips({ animate: true })).toContain('Upfront price estimate');
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(4000);
    expect(renderChips({ animate: true })).toContain('Request in a few taps');
    vi.advanceTimersByTime(4000);
    expect(renderChips({ animate: true })).toContain('Track every trip');
    vi.advanceTimersByTime(4000);
    expect(renderChips({ animate: true })).toContain('Upfront price estimate');

    vi.advanceTimersByTime(4000);
    expect(renderChips({ animate: true })).toContain('Request in a few taps');
    const nextItems = ['First chip', 'Second chip', 'Third chip'] as const;
    renderChips({ animate: true, items: nextItems });
    // Effect resets the index to 0; the next render reflects the reset item.
    expect(renderChips({ animate: true, items: nextItems })).toContain('First chip');
    expect(vi.getTimerCount()).toBe(1);

    unmountChips();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('schedules no timers for animate=false, empty, single-item or reduced-motion frames', () => {
    vi.useFakeTimers();
    resetRuntime();
    expect(renderChips({ animate: false })).toContain('Upfront price estimate');
    expect(vi.getTimerCount()).toBe(0);

    unmountChips();
    resetRuntime();
    expect(renderChips({ items: [] })).toBe('');
    expect(vi.getTimerCount()).toBe(0);

    unmountChips();
    resetRuntime();
    expect(renderChips({ items: ['Only one'], animate: true })).toContain('Only one');
    expect(vi.getTimerCount()).toBe(0);

    unmountChips();
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => undefined }));
    resetRuntime();
    expect(renderChips({ animate: true })).toContain('Upfront price estimate');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('pauses while AppState is backgrounded and while the web page is hidden', () => {
    vi.useFakeTimers();
    vi.stubGlobal('document', documentStub);
    resetRuntime();
    expect(renderChips({ animate: true })).toContain('Upfront price estimate');
    expect(vi.getTimerCount()).toBe(1);

    appStateListeners.forEach((listener) => listener('background'));
    renderChips({ animate: true });
    expect(vi.getTimerCount()).toBe(0);

    appStateListeners.forEach((listener) => listener('active'));
    renderChips({ animate: true });
    expect(vi.getTimerCount()).toBe(1);

    documentStub.visibilityState = 'hidden';
    documentListeners.forEach((listener) => listener());
    renderChips({ animate: true });
    expect(vi.getTimerCount()).toBe(0);

    documentStub.visibilityState = 'visible';
    documentListeners.forEach((listener) => listener());
    renderChips({ animate: true });
    expect(vi.getTimerCount()).toBe(1);

    unmountChips();
    expect(vi.getTimerCount()).toBe(0);
  });
});
