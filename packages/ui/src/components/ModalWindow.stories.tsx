import type { Meta, StoryObj } from '@storybook/react';
import { Text, View } from 'react-native';
import { useTheme } from '../theme/TokenProvider';
import { bodyText } from '../theme/style';
import { Button } from './Button';
import { ModalWindow } from './ModalWindow';

interface ModalWindowStateProps {
  readonly open?: boolean;
  readonly busy?: boolean;
  readonly textScale?: number;
  readonly error?: string;
  readonly liveMessage?: string;
}

function ModalWindowState({
  open = true,
  busy = false,
  textScale = 1,
  error,
  liveMessage,
}: ModalWindowStateProps) {
  const t = useTheme();
  return (
    <View style={{ flex: 1, minHeight: 420, backgroundColor: t.color.bg }}>
      <Text
        style={{
          color: t.color.muted,
          ...bodyText(t),
          fontSize: t.font.body * textScale,
          padding: t.space[3],
        }}
      >
        Background content stays mounted behind the modal scrim.
      </Text>
      <ModalWindow
        open={open}
        onDismiss={() => undefined}
        dismissDisabled={busy}
        title="Confirm action"
        eyebrow="REVIEW"
        description="Generic role-agnostic modal window with token-only scrim, focus trap and scroll."
        scrimLabel="Dismiss"
        liveMessage={liveMessage}
        textScale={textScale}
        density="comfortable"
        testID="modal-window-demo"
      >
        <Text
          style={{
            color: t.color.fg,
            ...bodyText(t),
            fontSize: t.font.body * textScale,
          }}
        >
          Secondary content scrolls at 200% text without leaving the window.
        </Text>
        {error ? (
          <View accessibilityLiveRegion="polite">
            <Text
              style={{
                color: t.color.fg,
                ...bodyText(t),
                fontSize: t.font.body * textScale,
              }}
            >
              {error}
            </Text>
          </View>
        ) : null}
        <Button
          testID="modal-window-demo-confirm"
          label={busy ? 'Saving…' : 'Confirm'}
          icon="check"
          variant="primary"
          density="comfortable"
          disabled={busy}
          textScale={textScale}
        />
        <Button
          testID="modal-window-demo-dismiss"
          label="Not now"
          variant="secondary"
          density="comfortable"
          disabled={busy}
          textScale={textScale}
        />
      </ModalWindow>
    </View>
  );
}

const meta = {
  title: 'Components/ModalWindow',
  component: ModalWindowState,
} satisfies Meta<typeof ModalWindowState>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Open: Story = { args: { open: true, busy: false, textScale: 1 } };
export const Busy: Story = { args: { open: true, busy: true, textScale: 1 } };
export const TextScale200: Story = {
  args: {
    open: true,
    busy: false,
    textScale: 2,
    error: 'Could not save. Retry.',
    liveMessage: 'Could not save. Retry.',
  },
};
