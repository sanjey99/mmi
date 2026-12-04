import { Redirect, Stack } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { colors } from '../../src/theme';
import { useAuthStore } from '../../src/stores/authStore';
import { supabase } from '../../src/lib/supabase';
import { getCandidateOnboardingNoticeStatus } from '../../src/features/onboarding/noticeAcknowledgement';

export default function PracticeLayout() {
  const session = useAuthStore(state => state.session);
  const profile = useAuthStore(state => state.profile);
  const loading = useAuthStore(state => state.loading);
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

  if (loading || (session && profile?.onboarding_complete && acknowledgementRequired === null)) {
    return <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg.primary }}><ActivityIndicator accessibilityLabel="Checking your Privacy Notice acknowledgement" /></View>;
  }
  if (!session) return <Redirect href="/(auth)/login" />;
  if (!profile?.onboarding_complete || acknowledgementRequired) return <Redirect href="/onboarding" />;
  return (
    <Stack
      screenOptions={{
        headerShown: false,
        contentStyle: { backgroundColor: colors.bg.primary },
        animation: 'slide_from_right',
      }}
    />
  );
}
