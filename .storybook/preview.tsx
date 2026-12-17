import type { Preview } from '@storybook/react-vite';
import { TokenProvider } from '../packages/ui/src/theme/TokenProvider';
import { themeFor, type TokenMode } from '../packages/ui/src/theme/tokens';

/**
 * Token mode is a Storybook global. The provider is the only place app identity
 * could enter, and even there it is just the name of a token set.
 */
const preview: Preview = {
  globalTypes: {
    tokenMode: {
      description: 'Token set used to render the story',
      defaultValue: 'rider-light',
      toolbar: {
        title: 'Token mode',
        icon: 'circle',
        items: [
          { value: 'rider-light', title: 'Rider · light' },
          { value: 'rider-dark', title: 'Rider · dark' },
          { value: 'driver-light', title: 'Driver · light' },
          { value: 'driver-dark', title: 'Driver · dark' },
        ],
        dynamicTitle: true,
      },
    },
  },
  initialGlobals: { tokenMode: 'rider-light' },
  decorators: [
    (Story, context) => {
      const selected = String(context.globals.tokenMode ?? 'rider-light');
      const mode: TokenMode = selected.startsWith('driver') ? 'driver' : 'rider';
      const appearance = selected.endsWith('-dark') ? 'dark' : 'light';
      const t = themeFor(mode, appearance);
      return (
        <TokenProvider mode={mode} appearance={appearance}>
          <div
            style={{
              backgroundColor: t.color.bg,
              color: t.color.fg,
              minHeight: '100vh',
              padding: t.space[4],
              boxSizing: 'border-box',
            }}
          >
            <Story />
          </div>
        </TokenProvider>
      );
    },
  ],
  parameters: { layout: 'fullscreen' },
};

export default preview;
