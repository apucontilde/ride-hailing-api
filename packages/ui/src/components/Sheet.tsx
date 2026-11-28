import type { ReactNode } from 'react';
import { View, type ViewStyle } from 'react-native';
import { useTheme } from '../theme/TokenProvider';
import type { Density, TokenMode } from '../theme/types';
import { SectionHeader } from './SectionHeader';

export type SheetVariant = 'raised' | 'flat';

export interface SheetProps {
  title?: string;
  eyebrow?: string;
  children: ReactNode;
  variant?: SheetVariant;
  density?: Density;
  mode?: TokenMode;
}

export function Sheet({
  title,
  eyebrow,
  children,
  variant = 'raised',
  density = 'default',
  mode,
}: SheetProps) {
  const t = useTheme(mode);
  const raised = { boxShadow: t.shadow.surface } as unknown as ViewStyle;

  return (
    <View
      style={{
        backgroundColor: t.color.surface,
        borderColor: t.color.line,
        borderWidth: t.border.width,
        borderRadius: t.radius.lg,
        padding: density === 'compact' ? t.space[3] : t.space[4],
        gap: t.space[3],
        ...(variant === 'raised' ? raised : {}),
      }}
    >
      {title ? <SectionHeader title={title} eyebrow={eyebrow} density={density} mode={mode} /> : null}
      {children}
    </View>
  );
}
