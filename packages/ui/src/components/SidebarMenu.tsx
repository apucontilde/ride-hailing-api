import type { ReactNode } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { useTheme } from '../theme/TokenProvider';
import { metaText } from '../theme/style';
import type { TokenMode } from '../theme/types';
import { Button } from './Button';
import { SectionHeader } from './SectionHeader';
import { StatusChip } from './StatusChip';

export interface SidebarMenuItem {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  /** `planned` rows stay visible but non-interactive until their plan lands. */
  readonly state?: 'available' | 'planned';
  readonly active?: boolean;
  readonly onPress?: () => void;
  readonly testID?: string;
}

export interface MenuButtonProps {
  readonly onPress: () => void;
  readonly open?: boolean;
  readonly label?: string;
  readonly testID?: string;
  readonly mode?: TokenMode;
}

/** Always-visible drawer affordance; only theme and props vary between roles. */
export function MenuButton({
  onPress,
  open = false,
  label = 'Menu',
  testID,
  mode,
}: MenuButtonProps) {
  const t = useTheme(mode);
  return (
    <Pressable
      testID={testID ?? `${t.mode}-menu-open`}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ expanded: open }}
      onPress={onPress}
      style={{
        minWidth: t.size.touchMin,
        minHeight: t.size.touchMin,
        flexDirection: 'row',
        alignItems: 'center',
        gap: t.space[2],
        paddingHorizontal: t.space[2],
        borderRadius: t.radius.md,
        borderWidth: t.border.width,
        borderColor: t.color.line,
        backgroundColor: t.color.surface,
      }}
    >
      <View style={{ gap: t.space[1] }}>
        {[0, 1, 2].map((bar) => (
          <View
            key={bar}
            style={{
              width: t.space[3],
              height: t.border.width * 2,
              borderRadius: t.radius.sm,
              backgroundColor: t.color.fg,
            }}
          />
        ))}
      </View>
      <Text style={{ color: t.color.fg, fontSize: t.font.base, fontWeight: t.font.strong }}>{label}</Text>
    </Pressable>
  );
}

export interface SidebarMenuProps {
  readonly open: boolean;
  readonly items: readonly SidebarMenuItem[];
  readonly onClose: () => void;
  readonly title?: string;
  readonly eyebrow?: string;
  readonly footer?: ReactNode;
  readonly testID?: string;
  readonly closeTestID?: string;
  readonly mode?: TokenMode;
}

/** Role-agnostic side drawer. Content is supplied by the owning app. */
export function SidebarMenu({
  open,
  items,
  onClose,
  title = 'Menu',
  eyebrow = 'NAVIGATION',
  footer,
  testID,
  closeTestID,
  mode,
}: SidebarMenuProps) {
  const t = useTheme(mode);
  if (!open) return null;

  const rootTestID = testID ?? `${t.mode}-menu`;
  const drawerWidth = t.size.touchMin * 6;

  return (
    <View style={{ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, zIndex: 20 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Close menu"
        onPress={onClose}
        style={{
          position: 'absolute',
          top: 0,
          bottom: 0,
          left: 0,
          right: 0,
          backgroundColor: t.color.bg,
          opacity: 0.8,
        }}
      />
      <View
        testID={rootTestID}
        style={{
          position: 'absolute',
          top: 0,
          bottom: 0,
          left: 0,
          width: drawerWidth,
          backgroundColor: t.color.surface,
          borderRightWidth: t.border.width,
          borderRightColor: t.color.line,
          padding: t.space[3],
          gap: t.space[3],
        }}
      >
        <SectionHeader
          title={title}
          eyebrow={eyebrow}
          density="compact"
          mode={mode}
          trailing={
            <Button
              label="Close"
              variant="quiet"
              density="compact"
              testID={closeTestID ?? `${rootTestID}-close`}
              onPress={onClose}
            />
          }
        />
        <ScrollView contentContainerStyle={{ gap: t.space[2], paddingBottom: t.space[3] }}>
          {items.map((item) => {
            const planned = item.state === 'planned';
            const disabled = planned || item.onPress === undefined;
            const active = item.active === true;
            const foreground = active ? t.color.actionInk : planned ? t.color.muted : t.color.fg;
            return (
              <Pressable
                key={item.id}
                testID={item.testID ?? `${rootTestID}-item-${item.id}`}
                accessibilityRole="button"
                accessibilityLabel={item.label}
                accessibilityState={{ disabled, selected: active }}
                disabled={disabled}
                onPress={item.onPress}
                style={{
                  minHeight: t.size.touchMin,
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: t.space[2],
                  paddingHorizontal: t.space[2],
                  paddingVertical: t.space[2],
                  borderRadius: t.radius.md,
                  borderWidth: t.border.width,
                  borderColor: active ? t.color.action : t.color.line,
                  backgroundColor: active ? t.color.action : t.color.surface,
                }}
              >
                <View style={{ flex: 1, gap: t.space[1] }}>
                  <Text style={{ color: foreground, fontSize: t.font.base, fontWeight: t.font.strong }}>
                    {item.label}
                  </Text>
                  {item.description ? (
                    <Text style={{ color: foreground, ...metaText(t), fontSize: t.font.meta }}>
                      {item.description}
                    </Text>
                  ) : null}
                </View>
                {planned ? <StatusChip label="Planned" tone="quiet" density="compact" /> : null}
              </Pressable>
            );
          })}
        </ScrollView>
        {footer ? (
          <View
            style={{
              borderTopWidth: t.border.width,
              borderTopColor: t.color.line,
              paddingTop: t.space[3],
              gap: t.space[3],
            }}
          >
            {footer}
          </View>
        ) : null}
      </View>
    </View>
  );
}
