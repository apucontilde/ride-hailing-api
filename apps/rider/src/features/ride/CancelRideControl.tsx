import { useState } from 'react';
import { Text, View } from 'react-native';
import { Button, ErrorRow, Sheet, useTheme } from '@poc/ui';
import { useTextScale } from '../a11y/textScale';
import { canCancelRide } from './state';

export interface CancelRideControlProps {
  readonly status: string | undefined;
  readonly busy: boolean;
  readonly error: string | undefined;
  readonly onCancel: () => void;
}

/**
 * Explicit cancel action with a confirmation step. The rendered error is the
 * API failure message verbatim; a failed request never hides the current ride.
 */
export function CancelRideControl({ status, busy, error, onCancel }: CancelRideControlProps) {
  const theme = useTheme();
  const textScale = useTextScale();
  const [confirming, setConfirming] = useState(false);

  if (!canCancelRide(status)) {
    // A conflict refresh can move the ride out of the cancellable window; keep
    // the public API error visible until the next authoritative ride change.
    return error ? <ErrorRow testID="rider-cancel-error" message={error} variant="banner" /> : null;
  }

  if (!confirming) {
    return (
      <View style={{ gap: theme.space[2] }}>
        <Button
          testID="rider-cancel-ride"
          label="Cancel ride"
          icon="x"
          variant="quiet"
          onPress={() => setConfirming(true)}
          disabled={busy}
          textScale={textScale}
        />
        {error ? <ErrorRow testID="rider-cancel-error" message={error} variant="banner" /> : null}
      </View>
    );
  }

  return (
    <Sheet title="Cancel this ride?" eyebrow="CONFIRM" density="compact" variant="flat">
      <Text style={{ color: theme.color.muted, fontSize: theme.font.base * textScale }}>
        Cancel the ride and return to the request screen?
      </Text>
      {error ? <ErrorRow testID="rider-cancel-error" message={error} variant="banner" /> : null}
      <Button
        testID="rider-cancel-confirm"
        label={busy ? 'Cancelling…' : 'Confirm cancel'}
        icon="x"
        variant="primary"
        onPress={onCancel}
        disabled={busy}
        textScale={textScale}
      />
      <Button
        testID="rider-cancel-dismiss"
        label="Keep ride"
        variant="secondary"
        onPress={() => setConfirming(false)}
        disabled={busy}
        textScale={textScale}
      />
    </Sheet>
  );
}
