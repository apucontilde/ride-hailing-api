import { tokens as driverTokens } from '@poc/tokens/driver';
import { tokens as riderTokens } from '@poc/tokens';
import { describe, expect, it } from 'vitest';
import { createThemeStyles } from '../src/adapters/react-native.js';
import { toWebTheme } from '../src/adapters/web.js';
import { createTheme } from '../src/theme.js';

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
});
