import type { UiTheme } from '@poc/ui';
import type { MapKitTokenSource } from '@poc/mapkit';

/**
 * mapkit's contract takes token strings; the UI theme exposes parsed numbers.
 * Only units are added here — every value comes from the driver theme.
 */
export function mapKitTokens(theme: UiTheme): MapKitTokenSource {
  return {
    color: {
      route: theme.color.route,
      action: theme.color.action,
      actionInk: theme.color.actionInk,
      surface: theme.color.surface,
      mapBg: theme.color.mapBg,
      mapGrid: theme.color.mapGrid,
    },
    size: { routeWidth: `${String(theme.size.routeWidth)}px` },
    duration: { normal: theme.duration.normal },
    motion: { ease: theme.easing },
  };
}
