import React, { useEffect, useState } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, ScrollView, ActivityIndicator } from 'react-native';
import { Redirect, router } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuthStore } from '../src/stores/authStore';
import { Button } from '../src/components/ui/Button';
import { InlineNotice } from '../src/components/feedback/InlineNotice';
import { LegalFooter } from '../src/components/legal/LegalFooter';
import { colors, text } from '../src/theme';
import {
  PRIVACY_NOTICE_VERSION,
  completeCandidateOnboarding,
  getCandidateOnboardingNoticeStatus,
} from '../src/features/onboarding/noticeAcknowledgement';
import { supabase } from '../src/lib/supabase';
import { publicConfig } from '../src/lib/publicConfig';

const UNIVERSITIES = ['Oxford', 'Cambridge', 'UCL', 'Imperial', 'King\'s', 'Edinburgh', 'Manchester', 'Bristol', 'Leeds', 'Other'];
const YEARS = [2026, 2027, 2028];

export default function OnboardingScreen() {
  const [university, setUniversity] = useState('');
  const [year, setYear] = useState(2026);
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const refreshProfile = useAuthStore(s => s.refreshProfile);
  const session = useAuthStore(s => s.session);
  const profile = useAuthStore(s => s.profile);
  const authLoading = useAuthStore(s => s.loading);
  const [noticeReady, setNoticeReady] = useState(false);

  useEffect(() => {
    const savedUniversity = UNIVERSITIES.find(value => value.toLowerCase() === profile?.university_target?.toLowerCase());
    if (savedUniversity) setUniversity(savedUniversity);
    if (profile?.entry_year && YEARS.includes(profile.entry_year)) setYear(profile.entry_year);
  }, [profile?.entry_year, profile?.university_target]);

  useEffect(() => {
    if (authLoading || !session) return;
    let active = true;
    setNoticeReady(false);
    void getCandidateOnboardingNoticeStatus({ rpc: supabase.rpc.bind(supabase) })
      .then(() => {
        if (active) setNoticeReady(true);
      })
      .catch(() => {
        if (active) setErrorMessage('The current Privacy Notice is unavailable. Refresh or update the app before continuing.');
      });
    return () => { active = false; };
  }, [authLoading, session?.user.id]);

  const handleContinue = async () => {
    if (!university) {
      setErrorMessage('Choose a target university before entering the practice circuit.');
      return;
    }
    if (!acknowledged) {
      setErrorMessage('Please read the Terms and Privacy Notice before continuing.');
      return;
    }
    if (!noticeReady) {
      setErrorMessage('The current Privacy Notice is unavailable. Refresh or update the app before continuing.');
      return;
    }
    setErrorMessage(null);
    setLoading(true);
    try {
      await completeCandidateOnboarding({ rpc: supabase.rpc.bind(supabase) }, {
        universityTarget: university,
        entryYear: year,
      });
      await refreshProfile();
      router.replace(!profile?.onboarding_complete && publicConfig.billingEnabled === 'true' ? '/plans' : '/(tabs)');
    } catch (error) {
      const message = error && typeof error === 'object' && 'message' in error ? String(error.message) : '';
      if (message === 'candidate_privacy_notice_version_not_current') {
        setNoticeReady(false);
        setErrorMessage('The Privacy Notice changed while you were setting up. Refresh or update the app, then review the current notice before continuing.');
      } else {
        setErrorMessage('Your orientation details were not saved. Check your connection and try again.');
      }
    } finally {
      setLoading(false);
    }
  };

  if (authLoading) return <View style={styles.safe}><ActivityIndicator accessibilityLabel="Loading your account" /></View>;
  if (!session) return <Redirect href="/(auth)/login" />;

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
        <Text style={styles.station}>01 / ORIENT</Text>
        <Text style={styles.title}>Set your candidate brief</Text>
        <Text style={styles.sub}>Choose your target university and entry year to personalise your practice. Interview Station supports pre-university applicants, including students under 18.</Text>

        {errorMessage ? <InlineNotice title="Orientation incomplete" message={errorMessage} tone="error" /> : null}

        <Text style={styles.sectionLabel}>TARGET UNIVERSITY</Text>
        <View style={styles.grid}>
          {UNIVERSITIES.map(u => (
            <TouchableOpacity
              key={u}
              style={[styles.chip, university === u && styles.chipActive]}
              onPress={() => setUniversity(u)}
            >
              <Text style={[styles.chipText, university === u && styles.chipTextActive]}>{u}</Text>
            </TouchableOpacity>
          ))}
        </View>

        <Text style={styles.sectionLabel}>ENTRY YEAR</Text>
        <View style={styles.yearRow}>
          {YEARS.map(y => (
            <TouchableOpacity
              key={y}
              style={[styles.yearChip, year === y && styles.chipActive]}
              onPress={() => setYear(y)}
            >
              <Text style={[styles.chipText, year === y && styles.chipTextActive]}>{y}</Text>
            </TouchableOpacity>
          ))}
        </View>

        <Text style={styles.betaNote}>AI feedback is practice guidance and can be wrong. Your answers go to an AI provider for feedback; short excerpts remain with your results. Use made-up examples and leave out real patient details or anything sensitive. You can type instead of using the microphone. If anything is unclear, ask a parent, teacher, or another trusted adult before continuing.</Text>
        <LegalFooter />
        <TouchableOpacity accessibilityRole="checkbox" accessibilityState={{ checked: acknowledged }} accessibilityLabel="I have read the Terms and Privacy Notice" onPress={() => setAcknowledged(value => !value)} style={styles.acknowledgement}>
          <Text style={styles.check}>{acknowledged ? '☑' : '☐'}</Text>
          <Text style={styles.acknowledgementText}>I have read the Terms and Privacy Notice (version {PRIVACY_NOTICE_VERSION}).</Text>
        </TouchableOpacity>
        <Button label="Enter the circuit" onPress={handleContinue} loading={loading || !noticeReady} style={{ marginTop: 24 }} />
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg.primary },
  container: { width: '100%', maxWidth: 760, alignSelf: 'center', paddingHorizontal: 24, paddingTop: 40, paddingBottom: 48 },
  station: { ...text.labelMd, color: colors.teal[600], marginBottom: 12 },
  title: { ...text.displayLg, color: colors.primary[800], marginBottom: 8 },
  sub: { ...text.bodyLg, color: colors.neutral[600], marginBottom: 28, maxWidth: 620 },
  sectionLabel: { ...text.labelMd, color: colors.neutral[500], marginBottom: 12 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 24 },
  yearRow: { flexDirection: 'row', gap: 8 },
  betaNote: { ...text.bodyMd, color: colors.neutral[700], lineHeight: 24, marginTop: 12 },
  acknowledgement: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48, marginTop: 16 },
  acknowledgementText: { ...text.bodyMd, color: colors.neutral[700], flex: 1 },
  check: { ...text.headingLg, color: colors.teal[600] },
  chip: {
    paddingVertical: 8, paddingHorizontal: 16,
    borderRadius: 2, borderWidth: 1.5, borderColor: colors.bg.tertiary,
    backgroundColor: colors.bg.white,
  },
  chipActive: { backgroundColor: colors.teal[400], borderColor: colors.teal[400] },
  chipText: { ...text.bodyMd, color: colors.neutral[700] },
  chipTextActive: { color: colors.primary[900], fontFamily: 'SourceSans3_600SemiBold' },
  yearChip: {
    flex: 1, paddingVertical: 10, borderRadius: 2,
    borderWidth: 1.5, borderColor: colors.bg.tertiary,
    backgroundColor: colors.bg.white, alignItems: 'center',
  },
});
