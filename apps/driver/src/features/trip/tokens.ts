import type { UiTheme } from '@poc/ui';
import type { MapKitTokenSource } from '@poc/mapkit';
import { mapKitTokens as baseMapKitTokens } from '../../theme/mapTokens';

/**
 * Extends the shared map token bridge with the role ink/line tokens consumed by
 * the shared marker contract. All values still come from the driver theme.
 */
export function mapKitTokens(theme: UiTheme): MapKitTokenSource {
  const base = baseMapKitTokens(theme);
  return {
    ...base,
    color: {
      ...base.color,
      fg: theme.color.fg,
      muted: theme.color.muted,
      line: theme.color.line,
    },
  };
}
