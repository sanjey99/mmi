import { Redirect, Tabs } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActivityIndicator, View, Text, StyleSheet } from 'react-native';
import { colors, text } from '../../src/theme';
import { useAuthStore } from '../../src/stores/authStore';
import { previewTabs } from '../../src/navigation/tabConfig';
import { supabase } from '../../src/lib/supabase';
import { getCandidateOnboardingNoticeStatus } from '../../src/features/onboarding/noticeAcknowledgement';

function TabIcon({ focused, station, label }: { focused: boolean; station: string; label: string }) {
  return (
    <View style={[styles.tabItem, focused && styles.tabItemActive]}>
      <Text style={[styles.station, focused && styles.stationActive]}>
        {station}{'\n'}<Text style={[styles.tabLabel, focused && styles.tabLabelActive]}>{label}</Text>
      </Text>
    </View>
  );
}

export default function TabLayout() {
  const { session, profile, loading } = useAuthStore();
  const [acknowledgementRequired, setAcknowledgementRequired] = useState<boolean | null>(null);

  useEffect(() => {
    if (!session || !profile?.onboarding_complete) return;
    let active = true;
    setAcknowledgementRequired(null);
    void getCandidateOnboardingNoticeStatus({ rpc: supabase.rpc.bind(supabase) })
      .then(status => {
        if (active) setAcknowledgementRequired(status.acknowledgementRequired);
      })
      .catch(() => {
        if (active) setAcknowledgementRequired(true);
      });
    return () => { active = false; };
  }, [session?.user.id, profile?.onboarding_complete]);

  // Keep the selected tab mounted during a refresh of the same restored account.
  // A new account still waits until its own profile has been loaded.
  if (loading && (!session || profile?.id !== session.user.id || !profile.onboarding_complete)) {
    return (
      <View style={styles.loading}>
        <ActivityIndicator color={colors.teal[400]} size="large" />
      </View>
    );
  }
  if (!session) return <Redirect href="/(auth)/login" />;
  if (!profile?.onboarding_complete) return <Redirect href="/onboarding" />;
  if (acknowledgementRequired === null) {
    return <View style={styles.loading}><ActivityIndicator color={colors.teal[400]} size="large" accessibilityLabel="Checking your Privacy Notice acknowledgement" /></View>;
  }
  if (acknowledgementRequired) return <Redirect href="/onboarding" />;

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarStyle: {
          backgroundColor: colors.bg.white,
          borderTopColor: colors.primary[800],
          borderTopWidth: 2,
          height: 72,
          paddingBottom: 6,
        },
        tabBarShowLabel: true,
        tabBarIcon: () => null,
        tabBarIconStyle: { display: 'none' },
      }}
    >
      {previewTabs.map(tab => (
        <Tabs.Screen
          key={tab.route}
          name={tab.route}
          options={{
            title: tab.label,
            tabBarAccessibilityLabel: `${tab.station} ${tab.label}`,
            tabBarLabel: ({ focused }) => (
              <TabIcon focused={focused} station={tab.station} label={tab.label} />
            ),
          }}
        />
      ))}
      <Tabs.Screen
        name="questions"
        options={{ href: null }}
      />
      <Tabs.Screen
        name="tutor"
        options={{ href: null }}
      />
    </Tabs>
  );
}

const styles = StyleSheet.create({
  loading: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg.primary },
  tabItem: {
    minWidth: 84,
    minHeight: 52,
    alignItems: 'center',
    justifyContent: 'center',
    borderTopWidth: 6,
    borderTopColor: 'transparent',
  },
  tabItemActive: { borderTopColor: colors.teal[400] },
  station: {
    ...text.headingSm,
    color: colors.neutral[500],
    fontVariant: ['tabular-nums'],
    lineHeight: 18,
    textAlign: 'center',
  },
  stationActive: { color: colors.primary[900] },
  tabLabel: {
    ...text.labelMd,
    color: colors.neutral[600],
    textTransform: 'uppercase',
  },
  tabLabelActive: { color: colors.primary[900] },
});
