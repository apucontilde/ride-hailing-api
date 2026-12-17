import { tokens as driverTokens } from '@poc/tokens/driver';
import { tokens as riderTokens } from '@poc/tokens';
import { tokens as riderDarkTokens } from '@poc/tokens/rider-dark';
import { describe, expect, it } from 'vitest';
import { createThemeStyles } from '../src/adapters/react-native.js';
import { toWebTheme } from '../src/adapters/web.js';
import { createTheme } from '../src/theme.js';
import { resolveAppearance, tokensForRole } from '../src/tokens.js';

describe('role themes', () => {
  it('reads semantic values straight from the built token sets', () => {
    const rider = createTheme('rider');
    const driver = createTheme('driver');
    expect(rider.mode).toBe(riderTokens.app.mode);
    expect(driver.mode).toBe(driverTokens.app.mode);
    expect(rider.color.route).toBe(riderTokens.color.route);
    expect(driver.color.action).toBe(driverTokens.color.action);
    expect(rider.color.route).not.toBe(driver.color.route);
  });

  it('resolves system appearance and role defaults', () => {
    expect(resolveAppearance('system', 'dark')).toBe('dark');
    expect(resolveAppearance('light', 'dark')).toBe('light');
    expect(tokensForRole('rider', 'dark').app.mode).toBe('dark');
  });

  it('creates distinct rider light and dark token themes', () => {
    const riderLight = createTheme('rider', riderTokens, 'light');
    const riderDark = createTheme('rider', riderDarkTokens, 'dark');
    expect(riderLight.mode).toBe('light');
    expect(riderDark.mode).toBe('dark');
    expect(riderDark.appearancePreference).toBe('dark');
    expect(riderDark.color.bg).toBe(riderDarkTokens.color.bg);
    expect(riderDark.color.fg).toBe(riderDarkTokens.color.fg);
  });

  it('derives density and spacing from tokens only', () => {
    const rider = createTheme('rider');
    const driver = createTheme('driver');
    expect(rider.density.touchMin).toBe(Number.parseFloat(riderTokens.size.touchMin));
    expect(driver.density.touchMin).toBe(Number.parseFloat(driverTokens.size.touchMin));
    expect(rider.spacing.x3).toBe(Number.parseFloat(riderTokens.space['3']));
    expect(rider.motion.normalMs).toBe(Number.parseFloat(riderTokens.duration.normal));
  });

  it('maps the same theme to native styles and web CSS variables', () => {
    const theme = createTheme('driver');
    const styles = createThemeStyles(theme);
    expect(styles.action.backgroundColor).toBe(driverTokens.color.action);
    // Native styles take numeric dp; the CSS custom property keeps the px string.
    expect(styles.action.minHeight).toBe(Number.parseFloat(driverTokens.size.touchMin));
    const web = toWebTheme(theme);
    expect(web.mode).toBe('dark');
    expect(web.cssVariables['--color-route']).toBe(driverTokens.color.route);
    expect(web.cssVariables['--size-touch-min']).toBe(driverTokens.size.touchMin);
  });

  it('resolves system and manual appearance preferences', () => {
    expect(resolveAppearance('system', 'light')).toBe('light');
    expect(resolveAppearance('system', 'dark')).toBe('dark');
    expect(resolveAppearance('light', 'dark')).toBe('light');
    expect(resolveAppearance('dark', 'light')).toBe('dark');
  });

  it('selects complete driver light and dark token sets', () => {
    const light = tokensForRole('driver', 'light');
    const dark = tokensForRole('driver', 'dark');
    expect(light.app.mode).toBe('light');
    expect(dark.app.mode).toBe('dark');
    expect(light.color.bg).not.toBe(dark.color.bg);
    expect(light.size.touchMin).toBe(dark.size.touchMin);
  });
});
