import type { Meta, StoryObj } from '@storybook/react';
import { Text, View } from 'react-native';
import { bodyText, metaText } from '../theme/style';
import { useTheme } from '../theme/TokenProvider';
import { Button } from './Button';
import { SectionHeader } from './SectionHeader';
import { TierRow } from './TierRow';

function RiderShell() {
  const t = useTheme();
  return (
    <View style={{ flex: 1, backgroundColor: t.color.bg }}>
      <View style={{ flex: 58, backgroundColor: t.color.mapBg, alignItems: 'center', justifyContent: 'center' }}>
        <View
          style={{
            width: t.size.vehicle,
            height: t.size.vehicle,
            borderRadius: t.radius.md,
            backgroundColor: t.color.route,
          }}
        />
      </View>
      <View
        style={{
          flex: 42,
          backgroundColor: t.color.surface,
          padding: t.space[3],
          paddingBottom: 0,
          gap: t.space[2],
        }}
      >
        <SectionHeader title="Where to?" eyebrow="LIVE QUOTE" />
        <View style={{ flex: 1, gap: t.space[2] }}>
          <View style={{ gap: t.space[1], borderBottomColor: t.color.line, borderBottomWidth: t.border.width, paddingVertical: t.space[2] }}>
            <Text style={{ color: t.color.muted, ...metaText(t) }}>Pickup</Text>
            <Text style={{ color: t.color.fg, ...bodyText(t) }}>San José Central</Text>
          </View>
          <View style={{ gap: t.space[1], borderBottomColor: t.color.line, borderBottomWidth: t.border.width, paddingVertical: t.space[2] }}>
            <Text style={{ color: t.color.muted, ...metaText(t) }}>Destination</Text>
            <Text style={{ color: t.color.fg, ...bodyText(t) }}>Escazú</Text>
          </View>
          <TierRow label="Standard" detail="Price tier only" total="₡ 4,250" selected />
          <TierRow label="Comfort" detail="Price tier only" total="₡ 5,900" />
        </View>
        <View style={{ paddingTop: t.space[2], paddingBottom: t.space[3] }}>
          <Button label="Confirm ride" />
        </View>
      </View>
    </View>
  );
}

const meta = {
  title: 'Compositions/RiderShell',
  component: RiderShell,
} satisfies Meta<typeof RiderShell>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Portrait: Story = {};
