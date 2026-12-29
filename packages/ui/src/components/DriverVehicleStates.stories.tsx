import type { Meta, StoryObj } from '@storybook/react';
import { Pressable, SafeAreaView, ScrollView, Text, View } from 'react-native';
import { useTheme } from '../theme/TokenProvider';
import { Button } from './Button';
import { ErrorRow } from './ErrorRow';
import { SectionHeader } from './SectionHeader';
import { Sheet } from './Sheet';
import { TextField } from './TextField';

type DriverVehicleStoryState =
  | 'empty'
  | 'loaded'
  | 'saved'
  | 'loadError'
  | 'saveError'
  | 'stale';

const VEHICLE_TYPES = [
  ['sedan', 'Sedan'],
  ['suv', 'SUV'],
  ['hatchback', 'Hatchback'],
  ['van', 'Van'],
  ['premium', 'Premium'],
  ['motorcycle', 'Motorcycle'],
  ['bicycle', 'Bicycle'],
] as const;

interface DriverVehicleStateProps {
  readonly state?: DriverVehicleStoryState;
  readonly textScale?: number;
}

const LOADED_VALUES = {
  make: 'Toyota',
  model: 'Camry',
  color: 'Blanco',
  year: '2020',
  plateNumber: 'ABC123',
  vehicleType: 'sedan',
} as const;

function DriverVehicleState({
  state = 'loaded',
  textScale = 1,
}: DriverVehicleStateProps) {
  const t = useTheme();
  const empty = state === 'empty';
  const stale = state === 'stale';
  const loaded = state !== 'loadError';
  const values = empty
    ? {
        make: '',
        model: '',
        color: '',
        year: '',
        plateNumber: '',
        vehicleType: '',
      }
    : stale
      ? { ...LOADED_VALUES, plateNumber: 'NEW456' }
      : LOADED_VALUES;
  const errors: Partial<Record<'make' | 'model' | 'color' | 'year' | 'plateNumber', string>> =
    empty
      ? {
          make: 'Make is required',
          model: 'Model is required',
          color: 'Color is required',
          year: 'Year is required',
          plateNumber: 'Plate number is required',
        }
      : {};
  const error = state === 'loadError'
    ? 'failed to load vehicle'
    : state === 'saveError'
      ? 'failed to save vehicle'
      : stale
        ? 'vehicle details were modified; refresh and retry'
        : undefined;
  const saved = state === 'saved';
  const saveDisabled = empty || saved;

  return (
    <SafeAreaView
      testID="driver-vehicle"
      style={{ flex: 1, minHeight: t.size.touchMin * 10, backgroundColor: t.color.bg }}
    >
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ gap: t.space[3], padding: t.space[3] }}
        keyboardShouldPersistTaps="handled"
      >
        <SectionHeader
          title="Vehicle"
          eyebrow="DRIVER VEHICLE"
          density="comfortable"
          textScale={textScale}
        />

        {loaded ? (
          <Sheet
            title={empty ? 'Set up your vehicle' : 'Vehicle details'}
            density="comfortable"
          >
            <View style={{ gap: t.space[3] }}>
              {empty ? (
                <Text
                  testID="driver-vehicle-empty"
                  style={{ color: t.color.muted, fontSize: t.font.base * textScale }}
                >
                  No vehicle saved yet. Enter your vehicle details to get started.
                </Text>
              ) : null}
              <TextField
                label="Make"
                testID="driver-vehicle-make"
                value={values.make}
                placeholder="e.g. Toyota"
                helperText={errors.make}
                variant={errors.make ? 'error' : 'default'}
                density="comfortable"
                textScale={textScale}
              />
              <TextField
                label="Model"
                testID="driver-vehicle-model"
                value={values.model}
                placeholder="e.g. Camry"
                helperText={errors.model}
                variant={errors.model ? 'error' : 'default'}
                density="comfortable"
                textScale={textScale}
              />
              <TextField
                label="Color"
                testID="driver-vehicle-color"
                value={values.color}
                placeholder="e.g. White"
                helperText={errors.color}
                variant={errors.color ? 'error' : 'default'}
                density="comfortable"
                textScale={textScale}
              />
              <TextField
                label="Year"
                testID="driver-vehicle-year"
                value={values.year}
                placeholder="e.g. 2020"
                helperText={errors.year}
                variant={errors.year ? 'error' : 'default'}
                keyboardType="numeric"
                autoCapitalize="none"
                density="comfortable"
                textScale={textScale}
              />
              <TextField
                label="Plate number"
                testID="driver-vehicle-plate"
                value={values.plateNumber}
                placeholder="e.g. ABC123"
                helperText={errors.plateNumber}
                variant={errors.plateNumber ? 'error' : 'default'}
                autoCapitalize="characters"
                density="comfortable"
                textScale={textScale}
              />
              <View style={{ gap: t.space[2] }}>
                <Text style={{ color: t.color.fg, fontSize: t.font.base * textScale }}>
                  Vehicle type
                </Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: t.space[2] }}>
                  {VEHICLE_TYPES.map(([type, label]) => {
                    const active = values.vehicleType === type;
                    return (
                      <Pressable
                        key={type}
                        testID={`driver-vehicle-type-${type}`}
                        accessibilityRole="button"
                        accessibilityLabel={label}
                        accessibilityState={{ selected: active }}
                        aria-selected={active}
                        style={{
                          minHeight: t.size.touchMin,
                          minWidth: t.size.touchMin,
                          alignItems: 'center',
                          justifyContent: 'center',
                          paddingHorizontal: t.space[3],
                          paddingVertical: t.space[2],
                          borderRadius: t.radius.md,
                          borderWidth: t.border.width,
                          borderColor: active ? t.color.action : t.color.line,
                          backgroundColor: active ? t.color.action : t.color.surface,
                        }}
                      >
                        <Text
                          style={{
                            color: active ? t.color.actionInk : t.color.fg,
                            fontSize: t.font.base * textScale,
                          }}
                        >
                          {label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
                {empty ? (
                  <Text style={{ color: t.color.fg, fontSize: t.font.base * textScale }}>
                    Vehicle type is required
                  </Text>
                ) : null}
              </View>
              <Button
                testID="driver-vehicle-save"
                label="Save vehicle"
                icon="check"
                fullWidth
                density="comfortable"
                disabled={saveDisabled}
                textScale={textScale}
              />
              {saved ? (
                <Text
                  testID="driver-vehicle-saved"
                  accessibilityLiveRegion="polite"
                  style={{ color: t.color.fg, fontSize: t.font.base * textScale }}
                >
                  Vehicle saved
                </Text>
              ) : null}
            </View>
          </Sheet>
        ) : null}

        {error ? (
          <ErrorRow
            testID="driver-vehicle-error"
            message={error}
            onRetry={() => undefined}
            retryLabel={stale ? 'Refresh' : 'Retry'}
            variant="banner"
            density="comfortable"
          />
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

const meta = {
  title: 'Compositions/DriverVehicleStates',
  component: DriverVehicleState,
} satisfies Meta<typeof DriverVehicleState>;

export default meta;
type Story = StoryObj<typeof meta>;

export const EmptySetup: Story = { args: { state: 'empty', textScale: 1 } };
export const LoadedVehicle: Story = { args: { state: 'loaded', textScale: 1 } };
export const Saved: Story = { args: { state: 'saved', textScale: 1 } };
export const LoadError: Story = { args: { state: 'loadError', textScale: 1 } };
export const SaveError: Story = { args: { state: 'saveError', textScale: 1 } };
export const StaleConflict: Story = { args: { state: 'stale', textScale: 1 } };
export const TextScale200: Story = { args: { state: 'loaded', textScale: 2 } };
