import { ScrollView } from 'react-native';
import { SectionHeader, useTheme } from '@poc/ui';
import { ScreenFrame } from '../a11y/ScreenFrame';
import { useTextScale } from '../a11y/textScale';
import PaymentMethodsSection from './PaymentMethodsSection';

/**
 * Dedicated rider Payments screen (menu section `payments`): the single home
 * for saved payment methods, adding/removing them and choosing the default.
 */
export default function PaymentsScreen() {
  const theme = useTheme();
  const textScale = useTextScale();
  return (
    <ScreenFrame testID="rider-payments">
      <ScrollView
        keyboardShouldPersistTaps="handled"
        style={{ flex: 1 }}
        contentContainerStyle={{
          padding: theme.space[4],
          gap: theme.space[3],
          maxWidth: theme.size.touchMin * 12,
          width: '100%',
          alignSelf: 'center',
        }}
      >
        <SectionHeader title="Payment methods" eyebrow="PAYMENTS" textScale={textScale} />
        <PaymentMethodsSection />
      </ScrollView>
    </ScreenFrame>
  );
}
