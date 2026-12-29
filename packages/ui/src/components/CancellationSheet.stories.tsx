import type { Meta, StoryObj } from '@storybook/react';
import { CancellationSheet } from './CancellationSheet';
import { cancellationDeadlineHint, cancellationWaiverLabel, type CancellationOptionView } from './cancellation';

const freeOption: CancellationOptionView = {
  reasonCode: 'rider_changed_plan',
  label: 'Rider changed plans',
  faultParty: 'rider',
  chargeable: false,
  feeCents: 0,
  currency: 'USD',
  waiverReason: 'no_policy',
  freeCancelUntil: null,
  waitThresholdUntil: null,
};

const feeOption: CancellationOptionView = {
  reasonCode: 'rider_changed_plan',
  label: 'Rider changed plans',
  faultParty: 'rider',
  chargeable: true,
  feeCents: 350,
  currency: 'USD',
  waiverReason: '',
  freeCancelUntil: '2026-12-28T15:02:00Z',
  waitThresholdUntil: null,
  policyCode: 'late',
};

const driverFaultOption: CancellationOptionView = {
  reasonCode: 'driver_unavailable',
  label: 'Driver unavailable',
  faultParty: 'driver',
  chargeable: true,
  feeCents: 500,
  currency: 'USD',
  waiverReason: '',
  freeCancelUntil: null,
  waitThresholdUntil: null,
  policyCode: 'driver_fault',
};

const commonArgs = {
  title: 'Cancel ride?',
  eyebrow: 'CANCELLATION',
  description: 'Choose a reason. The server-provided fee is final.',
  options: [freeOption, feeOption],
  selectedReasonCode: 'rider_changed_plan',
  onSelectReason: () => undefined,
  note: '',
  onNoteChange: () => undefined,
  optionCost: (option: CancellationOptionView) => ({
    primary: option.chargeable ? `USD ${(option.feeCents / 100).toFixed(2)}` : cancellationWaiverLabel(option.waiverReason),
    detail: option.chargeable ? `Fault: ${option.faultParty}` : undefined,
  }),
  deadlineHint: (option: CancellationOptionView) =>
    cancellationDeadlineHint(option, Date.parse('2026-12-28T15:00:00Z')),
  onConfirm: () => undefined,
  onDismiss: () => undefined,
  testIDPrefix: 'rider-cancel',
};

const meta = {
  title: 'Components/CancellationSheet',
  component: CancellationSheet,
  args: commonArgs,
} satisfies Meta<typeof CancellationSheet>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Free: Story = { args: commonArgs };

export const Chargeable: Story = {
  args: {
    ...commonArgs,
    options: [feeOption],
  },
};

export const DriverFaultDisclosure: Story = {
  args: {
    ...commonArgs,
    title: 'Cancel trip?',
    testIDPrefix: 'driver-cancel',
    options: [driverFaultOption],
    selectedReasonCode: 'driver_unavailable',
    optionCost: (option: CancellationOptionView) => ({
      primary: `USD ${(option.feeCents / 100).toFixed(2)}`,
      detail: 'Driver-fault fee may be assessed to your account',
    }),
  },
};

export const Loading: Story = {
  args: {
    ...commonArgs,
    loading: true,
    options: [],
    selectedReasonCode: undefined,
  },
};

export const PreviewError: Story = {
  args: {
    ...commonArgs,
    options: [],
    selectedReasonCode: undefined,
    previewError: 'Could not load cancellation options.',
    onRetryPreview: () => undefined,
  },
};

export const Empty: Story = {
  args: {
    ...commonArgs,
    options: [],
    selectedReasonCode: undefined,
    emptyLabel: 'This ride can no longer be cancelled.',
  },
};

export const SubmitError: Story = {
  args: {
    ...commonArgs,
    submitError: 'ride can no longer be cancelled',
  },
};

export const TextScale200: Story = {
  args: {
    ...commonArgs,
    textScale: 2,
  },
};
