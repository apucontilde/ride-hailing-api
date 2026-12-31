import type { Meta, StoryObj } from '@storybook/react';
import { ScrollView, View } from 'react-native';
import { useTheme } from '../theme/TokenProvider';
import { RideConfirmSheet } from './RideConfirmSheet';
import {
  StoryScreenFrame,
  StoryTopBar,
} from './RiderCompositionFixtures';

type ConfirmVariant = 'withStops' | 'cash' | 'stale';

interface RiderRequestConfirmStateProps {
  readonly variant?: ConfirmVariant;
  readonly textScale?: number;
}

function RiderRequestConfirmState({
  variant = 'withStops',
  textScale = 1,
}: RiderRequestConfirmStateProps) {
  const t = useTheme();
  const cash = variant === 'cash';
  return (
    <StoryScreenFrame testID="rider-home">
      <View style={{ flex: 1 }}>
        <StoryTopBar variant="home" textScale={textScale} />
        <View style={{ flex: 1, backgroundColor: t.color.mapBg, padding: t.space[3] }}>
          <ScrollView
            style={{ flex: 1 }}
            contentContainerStyle={{ justifyContent: 'flex-end', flexGrow: 1 }}
          >
            <RideConfirmSheet
              title="Review your ride"
              eyebrow="CONFIRM REQUEST"
              pickupLabel="Pickup"
              pickup="San José Central"
              dropoffLabel="Destination"
              dropoff="Escazú Village"
              stops={[
                { label: 'Stop 1', detail: 'E2E Transit Center' },
                { label: 'Stop 2' },
              ]}
              stopsLabel="Stops"
              stopsEmptyLabel="No stops"
              routeSummary="12.4 km · 18 min"
              routeSummaryLabel="Route summary"
              tierHeading="Vehicle"
              tierLabel="Standard"
              tierCaveat="Price tier only — dispatch does not guarantee this vehicle class."
              breakdown={[
                { label: 'Base fare', value: '₡ 2,500' },
                { label: 'Distance fare', value: '₡ 1,200' },
                { label: 'Time fare', value: '₡ 550' },
                { label: 'Total', value: '₡ 4,250' },
              ]}
              totalLabel="Total"
              total="₡ 4,250"
              totalNote="Quoted total from the server, not a charged final fare."
              paymentHeading="Payment"
              paymentMethod={cash ? 'Cash' : 'Visa ending in 4242'}
              paymentDetail={cash
                ? 'Pay the driver directly. The app only records that payment was received.'
                : 'Card · Expires 12/2030'}
              stale={variant === 'stale'}
              staleMessage="Your ride details changed. Refresh to review the latest quote."
              refreshLabel="Refresh"
              onRefresh={() => undefined}
              submitLabel="Request ride"
              busyLabel="Requesting…"
              dismissLabel="Back"
              onConfirm={() => undefined}
              onDismiss={() => undefined}
              textScale={textScale}
              density="comfortable"
              testIDPrefix="rider-request-confirm"
            />
          </ScrollView>
        </View>
      </View>
    </StoryScreenFrame>
  );
}

const meta = {
  title: 'Compositions/RiderRequestConfirmStates',
  component: RiderRequestConfirmState,
} satisfies Meta<typeof RiderRequestConfirmState>;

export default meta;
type Story = StoryObj<typeof meta>;

export const WithStops: Story = { args: { variant: 'withStops' } };
export const CashPayment: Story = { args: { variant: 'cash' } };
export const Stale: Story = { args: { variant: 'stale' } };
