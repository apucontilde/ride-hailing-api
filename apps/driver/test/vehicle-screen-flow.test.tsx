import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiFailure } from '@poc/core';
import { themeFor } from '@poc/ui';
import type { VehicleScreenViewProps } from '../src/features/vehicle/VehicleScreen';

(globalThis as { React?: typeof React }).React = React;

const mockApi = vi.hoisted(() => ({
  getDriverVehicle: vi.fn(),
  updateDriverVehicle: vi.fn(),
}));

vi.mock('../src/api/client', () => ({
  driverApi: mockApi,
}));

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
    useCallback: <T extends (...args: never[]) => unknown>(callback: T, deps: readonly unknown[]) => {
      if (!runtime) return actual.useCallback(callback, deps);
      const hook = runtime;
      const slot = hook.index++;
      const previous = hook.slots[slot] as { callback: T; deps: readonly unknown[] } | undefined;
      if (!previous || depsChanged(previous.deps, deps)) {
        hook.slots[slot] = { callback, deps };
      }
      return (hook.slots[slot] as { callback: T }).callback;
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

vi.mock('react-native-svg', async () => {
  const React = await import('react');
  const Svg = ({ children }: { children?: import('react').ReactNode }) =>
    React.createElement('svg', null, children);
  const shape = (name: string) => (props: Record<string, unknown>) =>
    React.createElement(name, props);
  return {
    default: Svg,
    Circle: shape('circle'),
    Line: shape('line'),
    Path: shape('path'),
    Polygon: shape('polygon'),
    Polyline: shape('polyline'),
    Rect: shape('rect'),
  };
});

vi.mock('react-native', async () => {
  const React = await import('react');
  interface MockProps {
    children?: import('react').ReactNode;
    testID?: string;
    accessibilityLabel?: string;
    accessibilityLiveRegion?: string;
    accessibilityState?: Record<string, unknown>;
    disabled?: boolean;
    editable?: boolean;
    value?: string;
    placeholder?: string;
  }
  const View = ({ children, testID }: MockProps) =>
    React.createElement('div', { 'data-testid': testID }, children);
  const Text = ({ children, testID, accessibilityLiveRegion }: MockProps) =>
    React.createElement('span', { 'data-testid': testID, 'aria-live': accessibilityLiveRegion }, children);
  const Pressable = ({
    children,
    testID,
    accessibilityLabel,
    accessibilityState,
    disabled,
  }: MockProps) =>
    React.createElement(
      'button',
      {
        'data-testid': testID,
        'aria-label': accessibilityLabel,
        'data-selected': accessibilityState?.selected ? 'true' : 'false',
        'data-disabled': disabled ? 'true' : 'false',
        disabled: Boolean(disabled),
      },
      children,
    );
  const TextInput = ({
    testID,
    accessibilityLabel,
    placeholder,
    value,
    editable,
  }: MockProps) =>
    React.createElement('input', {
      'data-testid': testID,
      'aria-label': accessibilityLabel,
      placeholder,
      value,
      readOnly: true,
      disabled: editable === false,
    });
  const ScrollView = ({ children, testID }: MockProps) =>
    React.createElement('div', { 'data-testid': testID }, children);
  const SafeAreaView = ({ children, testID }: MockProps) =>
    React.createElement('div', { 'data-testid': testID }, children);
  return {
    View,
    Text,
    Pressable,
    TextInput,
    ScrollView,
    SafeAreaView,
    Platform: { OS: 'web' },
    PixelRatio: { getFontScale: () => 1 },
    useWindowDimensions: () => ({ width: 390, height: 844 }),
  };
});

const { VehicleScreen } = await import('../src/features/vehicle/VehicleScreen');

const VEHICLE_API = {
  id: 'vehicle-1',
  driver_id: 'driver-1',
  make: 'Toyota',
  model: 'Camry',
  color: 'White',
  year: 2020,
  plate_number: 'ABC123',
  vehicle_type: 'sedan',
  is_active: true,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  version: 1,
};

function failure(status: number, code: string, message: string): ApiFailure {
  return new ApiFailure({ status, code, message, retryable: false });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function resetRuntime(): void {
  runtime?.effects.forEach((record) => record.cleanup?.());
  runtime = {
    index: 0,
    slots: [],
    effects: new Map(),
    theme: themeFor('driver'),
  };
}

let lastProps: VehicleScreenViewProps | undefined;

function renderScreen(): string {
  if (!runtime) throw new Error('Hook runtime not initialized');
  runtime.index = 0;
  const element = VehicleScreen() as React.ReactElement<VehicleScreenViewProps>;
  lastProps = element.props;
  return renderToStaticMarkup(element);
}

function props(): VehicleScreenViewProps {
  if (!lastProps) throw new Error('Render the screen first');
  return lastProps;
}

function unmountScreen(): void {
  runtime?.effects.forEach((record) => record.cleanup?.());
  runtime = null;
}

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function inputValue(html: string, testID: string): string | undefined {
  const match = new RegExp(`<input[^>]*data-testid="${testID}"[^>]*>`).exec(html);
  return /value="([^"]*)"/.exec(match?.[0] ?? '')?.[1];
}

function fillDraft(values: Partial<Record<
  'make' | 'model' | 'color' | 'year' | 'plateNumber',
  string
>> = {}): void {
  props().onChange('make', values.make ?? 'Toyota');
  props().onChange('model', values.model ?? 'Camry');
  props().onChange('color', values.color ?? 'White');
  props().onChange('year', values.year ?? '2020');
  props().onChange('plateNumber', values.plateNumber ?? 'ABC123');
  props().onSelectType('sedan');
}

beforeEach(() => {
  mockApi.getDriverVehicle.mockReset();
  mockApi.updateDriverVehicle.mockReset();
  resetRuntime();
});

afterEach(() => {
  unmountScreen();
});

describe('VehicleScreen container load/save lifecycle', () => {
  it('loads null into the empty setup state with blank fields', async () => {
    mockApi.getDriverVehicle.mockResolvedValue({ vehicle: null });
    let html = renderScreen();
    expect(html).toContain('Loading…');
    expect(html).not.toContain('driver-vehicle-empty');
    await flush();
    html = renderScreen();
    expect(mockApi.getDriverVehicle).toHaveBeenCalledTimes(1);
    expect(html).toContain('driver-vehicle-empty');
    expect(inputValue(html, 'driver-vehicle-make')).toBe('');
    expect(inputValue(html, 'driver-vehicle-plate')).toBe('');
  });

  it('loads an existing vehicle into populated fields and selects its type', async () => {
    mockApi.getDriverVehicle.mockResolvedValue({ vehicle: VEHICLE_API });
    renderScreen();
    await flush();
    const html = renderScreen();
    expect(html).toContain('data-testid="driver-vehicle"');
    expect(html).not.toContain('driver-vehicle-empty');
    expect(inputValue(html, 'driver-vehicle-make')).toBe('Toyota');
    expect(inputValue(html, 'driver-vehicle-model')).toBe('Camry');
    expect(inputValue(html, 'driver-vehicle-color')).toBe('White');
    expect(inputValue(html, 'driver-vehicle-year')).toBe('2020');
    expect(inputValue(html, 'driver-vehicle-plate')).toBe('ABC123');
    expect(html).toMatch(/data-testid="driver-vehicle-type-sedan"[^>]*data-selected="true"|data-selected="true"[^>]*data-testid="driver-vehicle-type-sedan"/);
  });

  it('creates the first vehicle without expected_version, guards double taps, applies the returned version, and edits with it', async () => {
    mockApi.getDriverVehicle.mockResolvedValue({ vehicle: null });
    renderScreen();
    await flush();
    renderScreen();
    fillDraft();
    let html = renderScreen();
    expect(html).toContain('data-testid="driver-vehicle-save"');
    expect(html).not.toContain('driver-vehicle-saved');

    const firstSave = deferred<unknown>();
    mockApi.updateDriverVehicle.mockReturnValueOnce(firstSave.promise);
    // Double-tap before the first request settles: only one PUT is sent.
    props().onSave();
    props().onSave();
    expect(mockApi.updateDriverVehicle).toHaveBeenCalledTimes(1);
    expect(mockApi.updateDriverVehicle).toHaveBeenLastCalledWith({
      make: 'Toyota',
      model: 'Camry',
      color: 'White',
      year: 2020,
      plate_number: 'ABC123',
      vehicle_type: 'sedan',
    });
    expect(renderScreen()).toContain('Saving…');

    firstSave.resolve({ vehicle: { ...VEHICLE_API, plate_number: 'ABC123', version: 1 } });
    await flush();
    html = renderScreen();
    expect(html).toContain('driver-vehicle-saved');
    expect(html).toContain('aria-live="polite"');
    expect(inputValue(html, 'driver-vehicle-plate')).toBe('ABC123');

    // Editing clears the saved status; the next save sends the returned version.
    props().onChange('plateNumber', 'NEW456');
    html = renderScreen();
    expect(html).not.toContain('driver-vehicle-saved');
    const secondSave = deferred<unknown>();
    mockApi.updateDriverVehicle.mockReturnValueOnce(secondSave.promise);
    props().onSave();
    expect(mockApi.updateDriverVehicle).toHaveBeenCalledTimes(2);
    expect(mockApi.updateDriverVehicle).toHaveBeenLastCalledWith({
      make: 'Toyota',
      model: 'Camry',
      color: 'White',
      year: 2020,
      plate_number: 'NEW456',
      vehicle_type: 'sedan',
      expected_version: 1,
    });
    secondSave.resolve({ vehicle: { ...VEHICLE_API, plate_number: 'NEW456', version: 2 } });
    await flush();
    expect(renderScreen()).toContain('driver-vehicle-saved');
  });

  it('keeps the stale 409 draft, shows the message verbatim, and re-reads only on explicit Refresh', async () => {
    mockApi.getDriverVehicle.mockResolvedValueOnce({ vehicle: VEHICLE_API });
    renderScreen();
    await flush();
    renderScreen();
    props().onChange('plateNumber', 'DRAFT999');
    renderScreen();
    mockApi.updateDriverVehicle.mockRejectedValueOnce(
      failure(409, 'CONFLICT', 'vehicle details were modified; refresh and retry'),
    );
    props().onSave();
    await flush();
    let html = renderScreen();
    expect(inputValue(html, 'driver-vehicle-plate')).toBe('DRAFT999');
    expect(html).toContain('driver-vehicle-error');
    expect(html).toContain('vehicle details were modified; refresh and retry');
    expect(html).toContain('Refresh');
    expect(html).not.toContain('driver-vehicle-saved');
    // No auto-loop or automatic re-read after the stale conflict.
    expect(mockApi.getDriverVehicle).toHaveBeenCalledTimes(1);
    expect(mockApi.updateDriverVehicle).toHaveBeenCalledTimes(1);

    mockApi.getDriverVehicle.mockResolvedValueOnce({
      vehicle: { ...VEHICLE_API, make: 'Honda', version: 2 },
    });
    props().onRetry();
    await flush();
    html = renderScreen();
    expect(mockApi.getDriverVehicle).toHaveBeenCalledTimes(2);
    // Draft is retained while the refreshed vehicle/version stays authoritative.
    expect(inputValue(html, 'driver-vehicle-plate')).toBe('DRAFT999');
    expect(inputValue(html, 'driver-vehicle-make')).toBe('Toyota');
    expect(html).not.toContain('driver-vehicle-error');
    expect(html).not.toContain('Refresh');

    mockApi.updateDriverVehicle.mockResolvedValueOnce({
      vehicle: { ...VEHICLE_API, make: 'Honda', plate_number: 'DRAFT999', version: 3 },
    });
    props().onSave();
    expect(mockApi.updateDriverVehicle).toHaveBeenLastCalledWith({
      make: 'Toyota',
      model: 'Camry',
      color: 'White',
      year: 2020,
      plate_number: 'DRAFT999',
      vehicle_type: 'sedan',
      expected_version: 2,
    });
    await flush();
    expect(renderScreen()).toContain('driver-vehicle-saved');
  });

  it('retries load errors by re-reading the vehicle', async () => {
    mockApi.getDriverVehicle
      .mockRejectedValueOnce(failure(500, 'INTERNAL', 'failed to load vehicle'))
      .mockResolvedValueOnce({ vehicle: null });
    renderScreen();
    await flush();
    let html = renderScreen();
    expect(html).toContain('driver-vehicle-error');
    expect(html).toContain('failed to load vehicle');
    expect(html).toContain('Retry');
    expect(html).not.toContain('driver-vehicle-make');

    props().onRetry();
    await flush();
    html = renderScreen();
    expect(mockApi.getDriverVehicle).toHaveBeenCalledTimes(2);
    expect(html).not.toContain('driver-vehicle-error');
    expect(html).toContain('driver-vehicle-empty');
  });

  it('retries save errors by resubmitting the explicit action', async () => {
    mockApi.getDriverVehicle.mockResolvedValue({ vehicle: VEHICLE_API });
    renderScreen();
    await flush();
    renderScreen();
    mockApi.updateDriverVehicle.mockRejectedValueOnce(
      failure(422, 'VALIDATION_ERROR', 'Invalid plate number'),
    );
    props().onSave();
    await flush();
    let html = renderScreen();
    expect(html).toContain('driver-vehicle-error');
    expect(html).toContain('Invalid plate number');
    expect(html).toContain('Retry');

    mockApi.updateDriverVehicle.mockResolvedValueOnce({
      vehicle: { ...VEHICLE_API, version: 2 },
    });
    props().onRetry();
    await flush();
    html = renderScreen();
    expect(mockApi.updateDriverVehicle).toHaveBeenCalledTimes(2);
    expect(mockApi.updateDriverVehicle).toHaveBeenLastCalledWith({
      make: 'Toyota',
      model: 'Camry',
      color: 'White',
      year: 2020,
      plate_number: 'ABC123',
      vehicle_type: 'sedan',
      expected_version: 1,
    });
    expect(html).not.toContain('driver-vehicle-error');
    expect(html).toContain('driver-vehicle-saved');
  });

  it('ignores a load response after unmount and never writes late state', async () => {
    const pending = deferred<unknown>();
    mockApi.getDriverVehicle.mockReturnValueOnce(pending.promise);
    const html = renderScreen();
    expect(html).toContain('Loading…');
    // Simulate unmount: the effect cleanup invalidates the pending request.
    runtime?.effects.forEach((record) => record.cleanup?.());
    pending.resolve({ vehicle: VEHICLE_API });
    await flush();
    expect(JSON.stringify(runtime?.slots)).not.toContain('Toyota');
    expect(JSON.stringify(runtime?.slots)).not.toContain('Camry');
  });
});
