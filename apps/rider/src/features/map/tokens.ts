import type { UiTheme } from '@poc/ui';
import type { MapKitTokenSource } from '@poc/mapkit';

/** Convert the RN numeric theme into mapkit's string-token contract. */
export function mapKitTokens(theme: UiTheme): MapKitTokenSource {
  return {
    color: {
      route: theme.color.route,
      action: theme.color.action,
      actionInk: theme.color.actionInk,
      surface: theme.color.surface,
      mapBg: theme.color.mapBg,
      mapGrid: theme.color.mapGrid,
      fg: theme.color.fg,
      muted: theme.color.muted,
      line: theme.color.line,
    },
    size: { routeWidth: `${theme.size.routeWidth}px` },
    duration: { normal: theme.duration.normal },
    motion: { ease: theme.easing },
  };
}
