import type { StorybookConfig } from '@storybook/react-vite';

/** Storybook is the web renderer for the same react-native source Expo uses. */
const config: StorybookConfig = {
  stories: ['../packages/ui/src/**/*.stories.@(ts|tsx)'],
  addons: [],
  framework: { name: '@storybook/react-vite', options: {} },
  viteFinal: async (viteConfig) => {
    viteConfig.resolve ??= {};
    const current = viteConfig.resolve.alias;
    const entries = Array.isArray(current)
      ? current
      : current
        ? Object.entries(current).map(([find, replacement]) => ({ find, replacement }))
        : [];
    viteConfig.resolve.alias = [
      ...entries,
      // Exact match only: react-native-web itself must not be rewritten.
      { find: /^react-native$/, replacement: 'react-native-web' },
    ];
    return viteConfig;
  },
};

export default config;
