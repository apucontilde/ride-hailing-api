import type { Meta, StoryObj } from '@storybook/react';
import { ScrollView, Text, View } from 'react-native';
import { useTheme } from '../theme/TokenProvider';
import { bodyText, metaText } from '../theme/style';
import { Button } from './Button';
import { ErrorRow } from './ErrorRow';
import { SectionHeader } from './SectionHeader';
import { StatusChip } from './StatusChip';
import { TextField } from './TextField';
import {
  StoryCard,
  StoryScreenFrame,
  StoryTopBar,
} from './RiderCompositionFixtures';

type AccountSection = 'profile' | 'preferences' | 'payments';
type PaymentState = 'ready' | 'loading' | 'empty' | 'load-error';

interface RiderAccountStateProps {
  readonly section?: AccountSection;
  readonly textScale?: number;
  readonly saved?: boolean;
  readonly showError?: boolean;
  readonly paymentState?: PaymentState;
  readonly showDefaultStatus?: boolean;
}

function RiderAccountState({
  section = 'profile',
  textScale = 1,
  saved = false,
  showError = false,
  paymentState = 'ready',
  showDefaultStatus = false,
}: RiderAccountStateProps) {
  const t = useTheme();
  const stacked = textScale > 1;
  const rootTestID =
    section === 'profile'
      ? 'rider-profile'
      : section === 'preferences'
        ? 'rider-preferences'
        : 'rider-payments';
  return (
    <StoryScreenFrame testID={rootTestID}>
      <View style={{ flex: 1 }}>
        <StoryTopBar variant="section" textScale={textScale} />
        <ScrollView
          keyboardShouldPersistTaps="handled"
          style={{ flex: 1 }}
          contentContainerStyle={{
            padding: t.space[4],
            gap: t.space[3],
            maxWidth: t.size.touchMin * 12,
            width: '100%',
            alignSelf: 'center',
          }}
        >
          {section === 'profile' ? (
            <>
              <SectionHeader title="Profile" eyebrow="RIDER ACCOUNT" textScale={textScale} />
              <TextField
                label="Name"
                testID="rider-profile-name"
                value="Ana Rider"
                onChangeText={() => undefined}
                autoCapitalize="words"
                textScale={textScale}
              />
              <View style={{ gap: t.space[1] }}>
                <Text style={{ color: t.color.fg, ...bodyText(t), fontSize: t.font.body * textScale }}>
                  Email
                </Text>
                <View
                  style={{
                    minHeight: t.size.touchMin,
                    justifyContent: 'center',
                    paddingHorizontal: t.space[3],
                    backgroundColor: t.color.surface,
                    borderColor: t.color.line,
                    borderWidth: t.border.width,
                    borderRadius: t.radius.md,
                  }}
                >
                  <Text
                    testID="rider-profile-email"
                    style={{ color: t.color.fg, ...bodyText(t), fontSize: t.font.body * textScale }}
                  >
                    ana@example.com
                  </Text>
                </View>
              </View>
              <TextField
                label="Phone"
                value="+506 8888 0100"
                onChangeText={() => undefined}
                keyboardType="phone-pad"
                autoCapitalize="none"
                autoCorrect={false}
                textScale={textScale}
              />
              <View style={{ gap: t.space[1] }}>
                <Text style={{ color: t.color.fg, ...bodyText(t), fontSize: t.font.body * textScale }}>
                  Role
                </Text>
                <Text style={{ color: t.color.muted, ...metaText(t) }}>rider</Text>
              </View>
              {showError ? (
                <ErrorRow testID="rider-profile-error" message="Profile could not be saved." />
              ) : null}
              {saved ? (
                <Text
                  testID="rider-profile-saved"
                  accessibilityLiveRegion="polite"
                  style={{ color: t.color.fg, ...bodyText(t), fontSize: t.font.body * textScale }}
                >
                  Profile saved
                </Text>
              ) : null}
              <Button
                testID="rider-profile-save"
                label="Save profile"
                icon="check"
                textScale={textScale}
              />
            </>
          ) : null}

          {section === 'preferences' ? (
            <>
              <SectionHeader title="Preferences" eyebrow="RIDER ACCOUNT" textScale={textScale} />
              {showError ? (
                <ErrorRow
                  testID="rider-preferences-error"
                  message="Preferences could not be saved."
                  onRetry={() => undefined}
                />
              ) : null}
              <TextField
                label="Preferences (JSON object)"
                testID="rider-preferences-json"
                value={showError ? '{"language":}' : '{"language":"es","notifications":true}'}
                onChangeText={() => undefined}
                helperText="Enter a JSON object up to 16 KiB."
                autoCapitalize="none"
                autoCorrect={false}
                density="compact"
                textScale={textScale}
              />
              {saved ? (
                <Text
                  testID="rider-preferences-saved"
                  accessibilityLiveRegion="polite"
                  style={{ color: t.color.fg, ...bodyText(t), fontSize: t.font.body * textScale }}
                >
                  Preferences saved
                </Text>
              ) : null}
              <Button
                testID="rider-preferences-save"
                label="Save preferences"
                icon="check"
                textScale={textScale}
              />
            </>
          ) : null}

          {section === 'payments' ? (
            <>
              <SectionHeader title="Payment methods" eyebrow="PAYMENTS" textScale={textScale} />
              <View testID="rider-payment-methods" style={{ gap: t.space[3] }}>
                {paymentState === 'loading' ? (
                  <Text
                    style={{
                      color: t.color.muted,
                      ...metaText(t),
                      fontSize: t.font.meta * textScale,
                    }}
                  >
                    Loading payment methods…
                  </Text>
                ) : null}

                {paymentState === 'load-error' ? (
                  <ErrorRow
                    testID="rider-payment-error"
                    message="Payment methods could not be loaded."
                    onRetry={() => undefined}
                  />
                ) : null}

                {paymentState === 'ready' || paymentState === 'empty' ? (
                  <>
                    {paymentState === 'empty' ? (
                      <Text
                        style={{
                          color: t.color.muted,
                          ...metaText(t),
                          fontSize: t.font.meta * textScale,
                        }}
                      >
                        No payment methods saved.
                      </Text>
                    ) : (
                      <StoryCard>
                        {[
                          {
                            id: 'pm1',
                            label: 'Visa ending in 4242',
                            detail: 'Card · Expires 12/2030',
                            isDefault: true,
                          },
                          {
                            id: 'pm2',
                            label: 'Wallet ending in 0100',
                            detail: 'Wallet',
                            isDefault: false,
                          },
                        ].map((method) => (
                          <View
                            key={method.id}
                            testID={`rider-payment-method-${method.id}`}
                            style={{
                              flexDirection: stacked ? 'column' : 'row',
                              flexWrap: 'wrap',
                              alignItems: stacked ? 'stretch' : 'center',
                              gap: t.space[2],
                              paddingVertical: t.space[1],
                            }}
                          >
                            <View style={{ flex: stacked ? undefined : 1, gap: t.space[1] }}>
                              <View
                                style={{
                                  flexDirection: 'row',
                                  flexWrap: 'wrap',
                                  alignItems: 'center',
                                  gap: t.space[2],
                                }}
                              >
                                <Text
                                  style={{
                                    color: t.color.fg,
                                    ...bodyText(t),
                                    fontSize: t.font.body * textScale,
                                  }}
                                >
                                  {method.label}
                                </Text>
                                {method.isDefault ? (
                                  <StatusChip
                                    testID={`rider-payment-method-default-badge-${method.id}`}
                                    label="Default"
                                    tone="accent"
                                    density="compact"
                                    textScale={textScale}
                                  />
                                ) : null}
                              </View>
                              <Text style={{ color: t.color.muted, ...metaText(t) }}>
                                {method.detail}
                              </Text>
                            </View>
                            <View
                              style={{
                                flexDirection: stacked ? 'column' : 'row',
                                flexWrap: 'wrap',
                                alignItems: stacked ? 'stretch' : 'center',
                                gap: t.space[2],
                              }}
                            >
                              <Button
                                testID={`rider-payment-method-default-${method.id}`}
                                label="Set as default"
                                icon="check"
                                variant="secondary"
                                density="compact"
                                disabled={method.isDefault}
                                accessibilityLabel={method.isDefault
                                  ? `Default payment method: ${method.label}`
                                  : `Set ${method.label} as default`}
                                textScale={textScale}
                              />
                              <Button
                                testID="rider-payment-method-remove"
                                label="Remove"
                                icon="x"
                                variant="quiet"
                                density="compact"
                                accessibilityLabel={`Remove ${method.label}`}
                                textScale={textScale}
                              />
                            </View>
                          </View>
                        ))}
                      </StoryCard>
                    )}

                    {showDefaultStatus ? (
                      <Text
                        testID="rider-payment-default-status"
                        accessibilityLiveRegion="polite"
                        style={{
                          color: t.color.fg,
                          ...bodyText(t),
                          fontSize: t.font.body * textScale,
                        }}
                      >
                        Visa ending in 4242 is now your default payment method.
                      </Text>
                    ) : null}

                    {showError ? (
                      <ErrorRow
                        testID="rider-payment-error"
                        message="That payment method is in use by an active ride."
                      />
                    ) : null}

                    <View style={{ gap: t.space[2] }}>
                      <Text
                        style={{
                          color: t.color.fg,
                          ...bodyText(t),
                          fontSize: t.font.body * textScale,
                          fontWeight: t.font.strong,
                        }}
                      >
                        Add payment method
                      </Text>
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: t.space[2] }}>
                        <Button
                          testID="rider-payment-method-type-card"
                          label="Card"
                          variant="primary"
                          density="compact"
                          accessibilityState={{ selected: true }}
                          textScale={textScale}
                        />
                        <Button
                          testID="rider-payment-method-type-wallet"
                          label="Wallet"
                          variant="secondary"
                          density="compact"
                          accessibilityState={{ selected: false }}
                          textScale={textScale}
                        />
                      </View>
                      <TextField
                        label="Card brand"
                        testID="rider-payment-method-brand"
                        value=""
                        placeholder="visa"
                        autoCapitalize="none"
                        autoCorrect={false}
                        density="compact"
                        textScale={textScale}
                      />
                      <TextField
                        label="Last 4 digits"
                        testID="rider-payment-method-last4"
                        value=""
                        placeholder="4242"
                        keyboardType="numeric"
                        autoCapitalize="none"
                        autoCorrect={false}
                        density="compact"
                        textScale={textScale}
                      />
                      <TextField
                        label="Expiry month"
                        testID="rider-payment-method-exp-month"
                        value=""
                        placeholder="12"
                        keyboardType="numeric"
                        autoCapitalize="none"
                        autoCorrect={false}
                        density="compact"
                        textScale={textScale}
                      />
                      <TextField
                        label="Expiry year"
                        testID="rider-payment-method-exp-year"
                        value=""
                        placeholder="2030"
                        keyboardType="numeric"
                        autoCapitalize="none"
                        autoCorrect={false}
                        density="compact"
                        textScale={textScale}
                      />
                      <Button
                        testID="rider-payment-method-add"
                        label="Add payment method"
                        icon="card"
                        textScale={textScale}
                      />
                    </View>
                  </>
                ) : null}
              </View>
            </>
          ) : null}
        </ScrollView>
      </View>
    </StoryScreenFrame>
  );
}

const meta = {
  title: 'Compositions/RiderAccountStates',
  component: RiderAccountState,
} satisfies Meta<typeof RiderAccountState>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Profile: Story = {
  args: { section: 'profile', saved: true },
};

export const Preferences: Story = {
  args: { section: 'preferences', saved: true },
};

export const PreferencesError: Story = {
  args: { section: 'preferences', showError: true },
};

export const PaymentMethods: Story = {
  args: { section: 'payments', paymentState: 'ready', showDefaultStatus: true },
};

export const PaymentMethodsLoading: Story = {
  args: { section: 'payments', paymentState: 'loading' },
};

export const PaymentMethodsEmpty: Story = {
  args: { section: 'payments', paymentState: 'empty' },
};

export const PaymentMethodsLoadError: Story = {
  args: { section: 'payments', paymentState: 'load-error' },
};

export const PaymentMethodsError: Story = {
  args: { section: 'payments', showError: true },
};

export const TextScale200: Story = {
  args: { section: 'profile', textScale: 2 },
};

export const TextScale200Preferences: Story = {
  args: { section: 'preferences', textScale: 2, saved: true },
};

export const TextScale200Payments: Story = {
  args: { section: 'payments', textScale: 2, paymentState: 'ready' },
};
