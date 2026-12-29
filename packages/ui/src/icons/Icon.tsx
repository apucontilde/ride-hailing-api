import type { ReactNode } from 'react';
import Svg, { Circle, Line, Path, Polygon, Polyline, Rect } from 'react-native-svg';
import {
  CAR_GLYPH_ASPECT_RATIO,
  CAR_GLYPH_PATH,
  CAR_GLYPH_VIEW_BOX,
  CAR_WHEELS_PATH,
  carGlyphWidthForHeight,
} from '@poc/mapkit';
import { useTheme } from '../theme/TokenProvider';
import type { TokenMode } from '../theme/types';

/**
 * One stroke-based icon family for the whole design system. Every glyph is
 * drawn on a 24×24 grid with round caps/joins so it stays legible beside the
 * neutral utility type ramp and inherits its ink colour from the theme.
 */
export const ICON_NAMES = [
  'alert-circle',
  'arrow-left',
  'car',
  'card',
  'check',
  'check-circle',
  'chevron-right',
  'circle-dot',
  'clock',
  'contrast',
  'flag',
  'home',
  'inbox',
  'info',
  'log-out',
  'map-pin',
  'menu',
  'message-square',
  'monitor',
  'moon',
  'person',
  'play',
  'power',
  'refresh',
  'route',
  'search',
  'shield',
  'star',
  'sun',
  'user',
  'x',
] as const;

export type IconName = (typeof ICON_NAMES)[number];

type Glyph = (stroke: string, strokeWidth: number, filled: boolean) => ReactNode;

const glyphs: Record<IconName, Glyph> = {
  'alert-circle': (stroke, strokeWidth) => (
    <>
      <Circle cx={12} cy={12} r={9} stroke={stroke} strokeWidth={strokeWidth} fill="none" />
      <Line x1={12} y1={8} x2={12} y2={12} stroke={stroke} strokeWidth={strokeWidth} strokeLinecap="round" />
      <Circle cx={12} cy={16} r={1} fill={stroke} />
    </>
  ),
  'arrow-left': (stroke, strokeWidth) => (
    <>
      <Line x1={19} y1={12} x2={5} y2={12} stroke={stroke} strokeWidth={strokeWidth} strokeLinecap="round" />
      <Polyline
        points="12 19 5 12 12 5"
        stroke={stroke}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
    </>
  ),
  car: (stroke) => (
    <>
      <Path d={CAR_GLYPH_PATH} fill={stroke} fillRule="evenodd" />
      <Path d={CAR_WHEELS_PATH} fill={stroke} />
    </>
  ),
  card: (stroke, strokeWidth) => (
    <>
      <Rect x={2} y={5} width={20} height={14} rx={2} stroke={stroke} strokeWidth={strokeWidth} fill="none" />
      <Line x1={2} y1={10} x2={22} y2={10} stroke={stroke} strokeWidth={strokeWidth} />
    </>
  ),
  check: (stroke, strokeWidth) => (
    <Polyline
      points="20 6 9 17 4 12"
      stroke={stroke}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      fill="none"
    />
  ),
  'check-circle': (stroke, strokeWidth) => (
    <>
      <Circle cx={12} cy={12} r={9} stroke={stroke} strokeWidth={strokeWidth} fill="none" />
      <Polyline
        points="16 9 11 14 8 11"
        stroke={stroke}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
    </>
  ),
  'chevron-right': (stroke, strokeWidth) => (
    <Polyline
      points="9 6 15 12 9 18"
      stroke={stroke}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      fill="none"
    />
  ),
  'circle-dot': (stroke, strokeWidth, filled) => (
    <>
      <Circle cx={12} cy={12} r={9} stroke={stroke} strokeWidth={strokeWidth} fill="none" />
      <Circle cx={12} cy={12} r={filled ? 4.5 : 3} fill={stroke} />
    </>
  ),
  clock: (stroke, strokeWidth) => (
    <>
      <Circle cx={12} cy={12} r={9} stroke={stroke} strokeWidth={strokeWidth} fill="none" />
      <Polyline
        points="12 7 12 12 16 14"
        stroke={stroke}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
    </>
  ),
  contrast: (stroke, strokeWidth) => (
    <>
      <Circle cx={12} cy={12} r={9} stroke={stroke} strokeWidth={strokeWidth} fill="none" />
      <Path d="M12 3a9 9 0 0 0 0 18Z" fill={stroke} stroke={stroke} strokeWidth={strokeWidth} />
    </>
  ),
  flag: (stroke, strokeWidth) => (
    <>
      <Path
        d="M5 15s1-1 4-1 5 2 8 2 4-1 4-1V4s-1 1-4 1-5-2-8-2-4 1-4 1Z"
        stroke={stroke}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
      <Line x1={5} y1={22} x2={5} y2={15} stroke={stroke} strokeWidth={strokeWidth} strokeLinecap="round" />
    </>
  ),
  home: (stroke, strokeWidth) => (
    <>
      <Path
        d="m3 10 9-7 9 7v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"
        stroke={stroke}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
      <Polyline
        points="9 22 9 13 15 13 15 22"
        stroke={stroke}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
    </>
  ),
  inbox: (stroke, strokeWidth) => (
    <>
      <Polyline
        points="22 12 16 12 14 15 10 15 8 12 2 12"
        stroke={stroke}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
      <Path
        d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11Z"
        stroke={stroke}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
    </>
  ),
  info: (stroke, strokeWidth) => (
    <>
      <Circle cx={12} cy={12} r={9} stroke={stroke} strokeWidth={strokeWidth} fill="none" />
      <Line x1={12} y1={16} x2={12} y2={12} stroke={stroke} strokeWidth={strokeWidth} strokeLinecap="round" />
      <Circle cx={12} cy={8} r={1} fill={stroke} />
    </>
  ),
  'log-out': (stroke, strokeWidth) => (
    <>
      <Path
        d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"
        stroke={stroke}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
      <Polyline
        points="16 17 21 12 16 7"
        stroke={stroke}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
      <Line x1={21} y1={12} x2={9} y2={12} stroke={stroke} strokeWidth={strokeWidth} strokeLinecap="round" />
    </>
  ),
  'map-pin': (stroke, strokeWidth) => (
    <>
      <Path
        d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"
        stroke={stroke}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
      <Circle cx={12} cy={10} r={3} stroke={stroke} strokeWidth={strokeWidth} fill="none" />
    </>
  ),
  menu: (stroke, strokeWidth) => (
    <>
      <Line x1={4} y1={6} x2={20} y2={6} stroke={stroke} strokeWidth={strokeWidth} strokeLinecap="round" />
      <Line x1={4} y1={12} x2={20} y2={12} stroke={stroke} strokeWidth={strokeWidth} strokeLinecap="round" />
      <Line x1={4} y1={18} x2={20} y2={18} stroke={stroke} strokeWidth={strokeWidth} strokeLinecap="round" />
    </>
  ),
  'message-square': (stroke, strokeWidth) => (
    <Path
      d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2Z"
      stroke={stroke}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      fill="none"
    />
  ),
  monitor: (stroke, strokeWidth) => (
    <>
      <Rect x={2} y={3} width={20} height={14} rx={2} stroke={stroke} strokeWidth={strokeWidth} fill="none" />
      <Line x1={8} y1={21} x2={16} y2={21} stroke={stroke} strokeWidth={strokeWidth} strokeLinecap="round" />
      <Line x1={12} y1={17} x2={12} y2={21} stroke={stroke} strokeWidth={strokeWidth} strokeLinecap="round" />
    </>
  ),
  moon: (stroke, strokeWidth) => (
    <Path
      d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"
      stroke={stroke}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      fill="none"
    />
  ),
  person: (stroke) => (
    <>
      <Circle cx={12} cy={5.4} r={4.6} fill={stroke} />
      <Path
        d="M8.3 12.8 Q8.3 9 12 9 Q15.7 9 15.7 12.8 L15.88 17.2 Q15.8 18.2 14.4 18.2 H9.6 Q8.2 18.2 8.12 17.2 Z"
        fill={stroke}
        stroke="none"
      />
      <Path
        d="M9.6 11 L7.2 14.4 M14.4 11 L16.8 14.4"
        fill="none"
        stroke={stroke}
        strokeWidth={2.9}
        strokeLinecap="round"
      />
      <Path
        d="M9.8 17.2 V20.8 M14.2 17.2 V20.8"
        fill="none"
        stroke={stroke}
        strokeWidth={3.3}
        strokeLinecap="round"
      />
    </>
  ),
  play: (stroke, strokeWidth) => (
    <Polygon
      points="6 3 20 12 6 21 6 3"
      stroke={stroke}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      fill="none"
    />
  ),
  power: (stroke, strokeWidth) => (
    <>
      <Path
        d="M18.36 6.64a9 9 0 1 1-12.73 0"
        stroke={stroke}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
      <Line x1={12} y1={2} x2={12} y2={12} stroke={stroke} strokeWidth={strokeWidth} strokeLinecap="round" />
    </>
  ),
  refresh: (stroke, strokeWidth) => (
    <>
      <Path
        d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"
        stroke={stroke}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
      <Polyline
        points="21 3 21 8 16 8"
        stroke={stroke}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
      <Path
        d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"
        stroke={stroke}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
      <Polyline
        points="8 16 3 16 3 21"
        stroke={stroke}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
    </>
  ),
  route: (stroke, strokeWidth) => (
    <>
      <Circle cx={6} cy={19} r={3} stroke={stroke} strokeWidth={strokeWidth} fill="none" />
      <Circle cx={18} cy={5} r={3} stroke={stroke} strokeWidth={strokeWidth} fill="none" />
      <Path
        d="M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15"
        stroke={stroke}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
    </>
  ),
  search: (stroke, strokeWidth) => (
    <>
      <Circle cx={11} cy={11} r={7} stroke={stroke} strokeWidth={strokeWidth} fill="none" />
      <Line x1={21} y1={21} x2={16.65} y2={16.65} stroke={stroke} strokeWidth={strokeWidth} strokeLinecap="round" />
    </>
  ),
  shield: (stroke, strokeWidth) => (
    <Path
      d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"
      stroke={stroke}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      fill="none"
    />
  ),
  star: (stroke, strokeWidth, filled) => (
    <Polygon
      points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"
      stroke={stroke}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      fill={filled ? stroke : 'none'}
    />
  ),
  sun: (stroke, strokeWidth) => (
    <>
      <Circle cx={12} cy={12} r={4} stroke={stroke} strokeWidth={strokeWidth} fill="none" />
      <Line x1={12} y1={2} x2={12} y2={4} stroke={stroke} strokeWidth={strokeWidth} strokeLinecap="round" />
      <Line x1={12} y1={20} x2={12} y2={22} stroke={stroke} strokeWidth={strokeWidth} strokeLinecap="round" />
      <Line x1={4.93} y1={4.93} x2={6.34} y2={6.34} stroke={stroke} strokeWidth={strokeWidth} strokeLinecap="round" />
      <Line x1={17.66} y1={17.66} x2={19.07} y2={19.07} stroke={stroke} strokeWidth={strokeWidth} strokeLinecap="round" />
      <Line x1={2} y1={12} x2={4} y2={12} stroke={stroke} strokeWidth={strokeWidth} strokeLinecap="round" />
      <Line x1={20} y1={12} x2={22} y2={12} stroke={stroke} strokeWidth={strokeWidth} strokeLinecap="round" />
      <Line x1={4.93} y1={19.07} x2={6.34} y2={17.66} stroke={stroke} strokeWidth={strokeWidth} strokeLinecap="round" />
      <Line x1={17.66} y1={6.34} x2={19.07} y2={4.93} stroke={stroke} strokeWidth={strokeWidth} strokeLinecap="round" />
    </>
  ),
  user: (stroke, strokeWidth) => (
    <>
      <Path
        d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"
        stroke={stroke}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
      <Circle cx={12} cy={7} r={4} stroke={stroke} strokeWidth={strokeWidth} fill="none" />
    </>
  ),
  x: (stroke, strokeWidth) => (
    <>
      <Line x1={18} y1={6} x2={6} y2={18} stroke={stroke} strokeWidth={strokeWidth} strokeLinecap="round" />
      <Line x1={6} y1={6} x2={18} y2={18} stroke={stroke} strokeWidth={strokeWidth} strokeLinecap="round" />
    </>
  ),
};

/** Width for a `car` icon rendered at `height` (shared 120×84 mapkit artwork aspect). */
export function carIconWidthForHeight(height: number): number {
  return carGlyphWidthForHeight(height);
}

export interface IconProps {
  readonly name: IconName;
  /** Rendered size; defaults to the theme marker size. For `car`, `size` is the height. */
  readonly size?: number;
  /** Explicit rendered width/height; `car` derives width from its 120×84 aspect when omitted. */
  readonly width?: number;
  readonly height?: number;
  readonly color?: string;
  readonly strokeWidth?: number;
  /** Fillable glyphs (star, circle-dot) render solid when true. */
  readonly filled?: boolean;
  readonly mode?: TokenMode;
  readonly testID?: string;
}

export function Icon({
  name,
  size,
  width,
  height,
  color,
  strokeWidth = 2,
  filled = false,
  mode,
  testID,
}: IconProps) {
  const t = useTheme(mode);
  const fallback = size ?? t.size.marker;
  const car = name === 'car';
  const carHeightFromWidth = car && width !== undefined && size === undefined
    ? Math.round(width / CAR_GLYPH_ASPECT_RATIO)
    : undefined;
  const renderedHeight = height ?? carHeightFromWidth ?? (car ? fallback : width ?? fallback);
  const renderedWidth = width ?? (car ? carGlyphWidthForHeight(renderedHeight) : renderedHeight);
  const stroke = color ?? t.color.fg;
  return (
    <Svg
      width={renderedWidth}
      height={renderedHeight}
      viewBox={car ? CAR_GLYPH_VIEW_BOX : '0 0 24 24'}
      fill="none"
      testID={testID}
    >
      {glyphs[name](stroke, strokeWidth, filled)}
    </Svg>
  );
}
