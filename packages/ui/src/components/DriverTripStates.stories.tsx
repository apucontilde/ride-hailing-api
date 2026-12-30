import type { Meta, StoryObj } from '@storybook/react';
import { ScrollView, Text, View, useWindowDimensions } from 'react-native';
import { useTheme } from '../theme/TokenProvider';
import { bodyText } from '../theme/style';
import { Button } from './Button';
import { MapOverlay } from './MapOverlay';
import { StoryVehicleMarker } from './RiderCompositionFixtures';
import { Sheet } from './Sheet';
import { TripStateRail, type TripStateRailStage } from './TripStateRail';

interface DriverTripStopView {
  readonly sequence: number;
  readonly address?: string;
}

interface DriverTripStateProps {
  readonly stage: TripStateRailStage;
  readonly estimate?: boolean;
  readonly error?: boolean;
  readonly nearPickup?: boolean;
  /** Flag-off fallback: explicit manual arrival instead of server-geofence-only flow. */
  readonly manualArrival?: boolean;
  /** In-progress pending intermediate stops (destination sentinel excluded). */
  readonly stops?: readonly DriverTripStopView[];
  readonly stopsUnavailable?: boolean;
  readonly stopPassBusy?: boolean;
  readonly stopPassError?: string;
}

function DriverTripState({
  stage,
  estimate,
  error,
  nearPickup,
  manualArrival,
  stops = [],
  stopsUnavailable = false,
  stopPassBusy = false,
  stopPassError,
}: DriverTripStateProps) {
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
              {stage === 'in_progress' && stops.length > 0 ? (
                <View testID="driver-trip-stops" style={{ gap: theme.space[2] }}>
                  {stops.map((stop, index) => (
                    <View
                      key={stop.sequence}
                      testID={`driver-trip-stop-${stop.sequence}`}
                      style={{
                        gap: theme.space[1],
                        paddingLeft: theme.space[3],
                        borderLeftWidth: theme.border.width,
                        borderLeftColor: index === 0 ? theme.color.action : theme.color.line,
                      }}
                    >
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space[2] }}>
                        <Text style={{ color: theme.color.fg, ...bodyText(theme) }}>
                          Stop {stop.sequence}
                        </Text>
                        {index === 0 ? (
                          <Text style={{ color: theme.color.action, ...bodyText(theme) }}>Next stop</Text>
                        ) : null}
                      </View>
                      {stop.address ? (
                        <Text style={{ color: theme.color.muted, ...bodyText(theme) }}>
                          {stop.address}
                        </Text>
                      ) : null}
                    </View>
                  ))}
                </View>
              ) : null}
              {stage === 'in_progress' && stopsUnavailable ? (
                <Text testID="driver-trip-stops-error" style={{ color: theme.color.muted, ...bodyText(theme) }}>
                  Ride stops could not be loaded.
                </Text>
              ) : null}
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
          <View style={{ gap: theme.space[2] }}>
            {stage === 'in_progress' ? (
              <>
                {stops.length > 1 && !stopsUnavailable ? (
                  <Button
                    label={stopPassBusy ? 'Passing stop…' : 'Pass next stop'}
                    icon="chevron-right"
                    variant="secondary"
                    disabled={stopPassBusy}
                    density="comfortable"
                    testID="driver-trip-pass-stop"
                  />
                ) : null}
                {stopPassError ? (
                  <Text testID="driver-trip-pass-stop-error" style={{ color: theme.color.muted, ...bodyText(theme) }}>
                    {stopPassError}
                  </Text>
                ) : null}
              </>
            ) : null}
            <Button label={actionLabel} icon={actionIcon} density="comfortable" />
          </View>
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
export const InProgressWithStops: Story = {
  args: {
    stage: 'in_progress',
    stops: [
      { sequence: 1, address: 'San Pedro centro' },
      { sequence: 2, address: 'Escazú village' },
    ],
  },
};
export const Completed: Story = { args: { stage: 'completed' } };
export const EstimatedInProgress: Story = { args: { stage: 'in_progress', estimate: true } };
export const RouteErrorArrived: Story = { args: { stage: 'arrived', error: true } };
