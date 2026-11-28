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
      defaultValue: 'rider',
      toolbar: {
        title: 'Token mode',
        icon: 'circle',
        items: [
          { value: 'rider', title: 'Rider · light' },
          { value: 'driver', title: 'Driver · dark' },
        ],
        dynamicTitle: true,
      },
    },
  },
  initialGlobals: { tokenMode: 'rider' },
  decorators: [
    (Story, context) => {
      const mode: TokenMode = context.globals.tokenMode === 'driver' ? 'driver' : 'rider';
      const t = themeFor(mode);
      return (
        <TokenProvider mode={mode}>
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
