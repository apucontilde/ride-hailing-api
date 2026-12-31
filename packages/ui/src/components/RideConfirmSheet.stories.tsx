import type { Meta, StoryObj } from '@storybook/react';
import { RideConfirmSheet } from './RideConfirmSheet';
import type { RideConfirmSheetProps } from './rideConfirm';

const breakdown = [
  { label: 'Base fare', value: '₡ 2,500' },
  { label: 'Distance fare', value: '₡ 1,200' },
  { label: 'Time fare', value: '₡ 550' },
  { label: 'Total', value: '₡ 4,250' },
];

const unknownBreakdown = [
  { label: 'Base fare', value: 'Price unavailable' },
  { label: 'Distance fare', value: 'Price unavailable' },
  { label: 'Time fare', value: 'Price unavailable' },
  { label: 'Total', value: 'Price unavailable' },
];

const commonArgs: RideConfirmSheetProps = {
  title: 'Review your ride',
  eyebrow: 'CONFIRM REQUEST',
  pickupLabel: 'Pickup',
  pickup: 'San José Central',
  dropoffLabel: 'Destination',
  dropoff: 'Escazú Village',
  stops: [
    { label: 'Stop 1', detail: 'E2E Transit Center' },
    { label: 'Stop 2', detail: 'E2E Museum' },
  ],
  stopsLabel: 'Stops',
  stopsEmptyLabel: 'No stops',
  routeSummary: '12.4 km · 18 min',
  routeSummaryLabel: 'Route summary',
  tierHeading: 'Vehicle',
  tierLabel: 'Standard',
  tierCaveat: 'Price tier only — dispatch does not guarantee this vehicle class.',
  breakdown,
  totalLabel: 'Total',
  total: '₡ 4,250',
  totalNote: 'Quoted total from the server, not a charged final fare.',
  paymentHeading: 'Payment',
  paymentMethod: 'Visa ending in 4242',
  paymentDetail: 'Card · Expires 12/2030',
  submitLabel: 'Request ride',
  busyLabel: 'Requesting…',
  dismissLabel: 'Back',
  staleMessage: 'Your ride details changed. Refresh to review the latest quote.',
  refreshLabel: 'Refresh',
  onRefresh: () => undefined,
  onConfirm: () => undefined,
  onDismiss: () => undefined,
  testIDPrefix: 'rider-request-confirm',
};

const meta = {
  title: 'Components/RideConfirmSheet',
  component: RideConfirmSheet,
  args: commonArgs,
} satisfies Meta<typeof RideConfirmSheet>;

export default meta;
type Story = StoryObj<typeof meta>;

export const WithStops: Story = { args: commonArgs };

export const WithoutStops: Story = {
  args: {
    ...commonArgs,
    stops: [],
    routeSummary: undefined,
  },
};

export const CashPayment: Story = {
  args: {
    ...commonArgs,
    paymentMethod: 'Cash',
    paymentDetail: 'Pay the driver directly. The app only records that payment was received.',
  },
};

export const UnknownPrice: Story = {
  args: {
    ...commonArgs,
    breakdown: unknownBreakdown,
    total: 'Price unavailable',
  },
};

export const Loading: Story = {
  args: {
    ...commonArgs,
    loading: true,
    loadingLabel: 'Loading quote…',
    total: 'Price unavailable',
  },
};

export const Error: Story = {
  args: {
    ...commonArgs,
    error: 'Route unavailable.',
  },
};

export const Busy: Story = {
  args: {
    ...commonArgs,
    busy: true,
  },
};

export const Stale: Story = {
  args: {
    ...commonArgs,
    stale: true,
  },
};

export const TextScale200: Story = {
  args: {
    ...commonArgs,
    textScale: 2,
  },
};
