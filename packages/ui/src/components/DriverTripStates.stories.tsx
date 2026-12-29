import type { Meta, StoryObj } from '@storybook/react';
import { ScrollView, Text, View, useWindowDimensions } from 'react-native';
import { useTheme } from '../theme/TokenProvider';
import { bodyText } from '../theme/style';
import { Button } from './Button';
import { MapOverlay } from './MapOverlay';
import { StoryVehicleMarker } from './RiderCompositionFixtures';
import { Sheet } from './Sheet';
import { TripStateRail, type TripStateRailStage } from './TripStateRail';

interface DriverTripStateProps {
  readonly stage: TripStateRailStage;
  readonly estimate?: boolean;
  readonly error?: boolean;
  readonly nearPickup?: boolean;
  /** Flag-off fallback: explicit manual arrival instead of server-geofence-only flow. */
  readonly manualArrival?: boolean;
}

function DriverTripState({ stage, estimate, error, nearPickup, manualArrival }: DriverTripStateProps) {
  const theme = useTheme();
  const { width, height } = useWindowDimensions();
  const portrait = height >= width;
  const actionLabel = stage === 'enroute'
    ? 'Refresh location'
    : stage === 'arrived'
      ? 'Start trip'
      : stage === 'in_progress'
        ? 'Complete trip'
        : 'Rate rider';
  const actionIcon = stage === 'enroute'
    ? 'refresh'
    : stage === 'arrived'
      ? 'play'
      : stage === 'in_progress'
        ? 'flag'
        : 'star';

  return (
    <View style={{ flex: 1, flexDirection: portrait ? 'column' : 'row', backgroundColor: theme.color.bg }}>
      {stage === 'completed' ? null : (
        <View style={{ flex: 58, backgroundColor: theme.color.mapBg, padding: theme.space[2], gap: theme.space[2] }}>
          <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
            <StoryVehicleMarker />
          </View>
          {estimate ? <MapOverlay tone="estimate" caption="Estimated · not fully road-routed" floating={false} density="compact" /> : null}
          {error ? <MapOverlay tone="error" caption="Route unavailable." floating={false} density="compact" /> : null}
        </View>
      )}
      <View
        style={{
          flex: stage === 'completed' ? 1 : 42,
          minWidth: portrait ? undefined : theme.size.touchMin * 6,
          backgroundColor: theme.color.surface,
          gap: theme.space[2],
          padding: theme.space[3],
        }}
      >
        <View testID={`driver-trip-stage-${stage === 'in_progress' ? 'in-progress' : stage}`}>
          <TripStateRail stage={stage} />
        </View>
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ gap: theme.space[2] }}>
          {nearPickup ? (
            <Text style={{ color: theme.color.muted, ...bodyText(theme) }}>
              Near pickup · advisory; arrival is confirmed by the server.
            </Text>
          ) : null}
          {stage === 'completed' ? (
            <Sheet title="Final fare" density="comfortable">
              <Text style={{ color: theme.color.fg, ...bodyText(theme) }}>USD 18.40 · Final charge</Text>
            </Sheet>
          ) : (
            <Sheet density="comfortable" variant="flat">
              <Text style={{ color: theme.color.muted, ...bodyText(theme) }}>Pickup · San Pedro</Text>
              <Text style={{ color: theme.color.muted, ...bodyText(theme) }}>Dropoff · Escazú</Text>
            </Sheet>
          )}
        </ScrollView>
        {stage === 'completed' ? (
          <View style={{ gap: theme.space[2] }}>
            <Button label={actionLabel} icon={actionIcon} density="comfortable" />
            <Button
              label="Done"
              icon="check"
              variant="secondary"
              density="comfortable"
              accessibilityHint="Closes this receipt and returns to online and offers"
            />
          </View>
        ) : manualArrival ? (
          <View style={{ gap: theme.space[2] }}>
            <Button label={actionLabel} icon={actionIcon} density="comfortable" />
            <Button label="Mark arrived" icon="check" density="comfortable" />
          </View>
        ) : (
          <Button label={actionLabel} icon={actionIcon} density="comfortable" />
        )}
      </View>
    </View>
  );
}

const meta = {
  title: 'Compositions/DriverTripStates',
  component: DriverTripState,
} satisfies Meta<typeof DriverTripState>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Enroute: Story = { args: { stage: 'enroute' } };
export const ManualArrivalFallback: Story = { args: { stage: 'enroute', manualArrival: true } };
export const Arrived: Story = { args: { stage: 'arrived', nearPickup: true } };
export const InProgress: Story = { args: { stage: 'in_progress' } };
export const Completed: Story = { args: { stage: 'completed' } };
export const EstimatedInProgress: Story = { args: { stage: 'in_progress', estimate: true } };
export const RouteErrorArrived: Story = { args: { stage: 'arrived', error: true } };
