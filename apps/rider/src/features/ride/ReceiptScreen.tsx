import { ScrollView, Text, View } from 'react-native';
import type { HandlerRideReceiptResponse } from '@ride-hailing/api-client';
import { Button, ErrorRow, SectionHeader, numericText, useTheme } from '@poc/ui';
import { formatApiMoney } from './format';
import { riderStatusCopy } from './state';

export interface ReceiptScreenProps {
  readonly receipt?: HandlerRideReceiptResponse;
  readonly rateError: string | undefined;
  readonly rated: boolean;
  readonly onRate: () => void;
  readonly onDone: () => void;
}

export default function ReceiptScreen({
  receipt,
  rateError,
  rated,
  onRate,
  onDone,
}: ReceiptScreenProps) {
  const theme = useTheme();
  const total = formatApiMoney(receipt?.receipt?.total, receipt?.receipt?.currency);
  const statusCopy = riderStatusCopy('completed');

  return (
    <View testID="rider-receipt" style={{ flex: 1, backgroundColor: theme.color.bg, padding: theme.space[4], gap: theme.space[3] }}>
      <SectionHeader title={statusCopy.primary} eyebrow={statusCopy.eyebrow} />
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ gap: theme.space[2] }}>
        <View style={{ gap: theme.space[1] }}>
          <Text style={{ color: theme.color.muted, fontSize: theme.font.base }}>Final charge</Text>
          <View testID="rider-receipt-total">
            <Text style={{ color: theme.color.fg, fontSize: theme.font.base, ...numericText(theme) }}>
              {total}
            </Text>
          </View>
        </View>
        {rateError ? <ErrorRow message={rateError} /> : null}
      </ScrollView>
      <View style={{ gap: theme.space[2] }}>
        <Button
          testID="rider-receipt-rate"
          label={rated ? 'Rated 5 of 5' : 'Rate driver 5 of 5'}
          variant="secondary"
          onPress={onRate}
        />
        <Button testID="rider-receipt-done" label="Done" onPress={onDone} />
      </View>
    </View>
  );
}
