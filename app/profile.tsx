import React, { useEffect, useMemo, useState } from 'react';
import {
  View, Text, StyleSheet, ScrollView, TouchableOpacity,
  TextInput,
} from 'react-native';
import { Redirect, router } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuthStore } from '../src/stores/authStore';
import { createCandidateMmiActivitySummaryApi } from '../src/features/candidateMmi/activitySummary';
import { createWorkbookImportApi } from '../src/features/workbookImport/client';
import { useAccountFocusedResource } from '../src/features/candidateMmi/useAccountFocusedResource';
import { supabase } from '../src/lib/supabase';
import { Card } from '../src/components/ui/Card';
import { Button } from '../src/components/ui/Button';
import { ConfirmAction } from '../src/components/feedback/ConfirmAction';
import { InlineNotice } from '../src/components/feedback/InlineNotice';
import { LegalFooter } from '../src/components/legal/LegalFooter';
import { navigateBackOr } from '../src/lib/navigation';
import { colors, text, layout } from '../src/theme';

const UK_UNIVERSITIES = [
  'Oxford', 'Cambridge', 'UCL', 'Imperial', "King's",
  'Edinburgh', 'Manchester', 'Bristol', 'Sheffield', 'Leeds',
  'Nottingham', 'Birmingham', 'Newcastle', 'Southampton', 'Cardiff',
];

export default function ProfileScreen() {
  const { profile, session, loading, updateProfile, signOut } = useAuthStore();
  const accountId = !loading && session && profile?.id === session.user.id ? session.user.id : null;
  const activityApi = useMemo(() => createCandidateMmiActivitySummaryApi(supabase), []);
  const workbookImportApi = useMemo(() => createWorkbookImportApi(supabase), []);
  const activity = useAccountFocusedResource(accountId, activityApi.getSummary);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(profile?.full_name ?? '');
  const [university, setUniversity] = useState(profile?.university_target ?? '');
  const [saving, setSaving] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [confirmingSignOut, setConfirmingSignOut] = useState(false);
  const [canImportWorkbook, setCanImportWorkbook] = useState(false);
  const [notice, setNotice] = useState<{ title: string; message: string; tone: 'success' | 'error' } | null>(null);

  useEffect(() => {
    let active = true;
    if (!session) {
      setCanImportWorkbook(false);
      return () => { active = false; };
    }
    void workbookImportApi.hasAccess().then((allowed) => {
      if (active) setCanImportWorkbook(allowed);
    }).catch(() => {
      if (active) setCanImportWorkbook(false);
    });
    return () => { active = false; };
  }, [session, workbookImportApi]);

  const toggleEditing = () => {
    if (saving) return;
    setName(profile?.full_name ?? '');
    setUniversity(profile?.university_target ?? '');
    setNotice(null);
    setEditing(current => !current);
  };

  const handleSave = async () => {
    setNotice(null);
    setSaving(true);
    try {
      await updateProfile({ full_name: name.trim(), university_target: university });
      setEditing(false);
      setNotice({ title: 'Profile saved', message: 'Your preview profile is up to date.', tone: 'success' });
    } catch {
      setNotice({ title: 'Profile not saved', message: 'Check your connection and try again.', tone: 'error' });
    } finally {
      setSaving(false);
    }
  };

  const handleSignOut = () => {
    if (confirmingSignOut || signingOut) return;
    setNotice(null);
    setConfirmingSignOut(true);
  };

  const confirmSignOut = async () => {
    setSigningOut(true);
    try {
      await signOut();
      router.replace('/(auth)/login');
    } catch {
      setConfirmingSignOut(false);
      setNotice({
        title: 'Still signed in',
        message: 'The sign-out request did not reach the server. Check your connection and try again.',
        tone: 'error',
      });
    } finally {
      setSigningOut(false);
    }
  };

  if (!loading && !session) return <Redirect href="/(auth)/login" />;
  if (!profile || !accountId) return null;

  // Generate avatar initials
  const nameParts = (profile.full_name ?? '').trim().split(/\s+/).filter(Boolean);
  const initials = nameParts.map(part => part[0]).slice(0, 2).join('').toUpperCase() || 'IS';

  return (
    <SafeAreaView style={styles.safe}>
      {/* Header */}
      <View style={styles.header}>
        <TouchableOpacity onPress={() => navigateBackOr(router, '/(tabs)')} accessibilityRole="button">
          <Text style={styles.backText}>Back to circuit</Text>
        </TouchableOpacity>
        <Text style={styles.headerTitle}>PROFILE</Text>
        <TouchableOpacity onPress={toggleEditing} accessibilityRole="button" accessibilityLabel={editing ? 'Cancel profile edits' : 'Edit profile'} disabled={saving} accessibilityState={{ disabled: saving }}>
          <Text style={styles.editText}>{editing ? 'Cancel' : 'Edit'}</Text>
        </TouchableOpacity>
      </View>

      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>

        {notice ? <InlineNotice {...notice} /> : null}

        {/* Avatar */}
        <View style={styles.avatarSection}>
          <View style={styles.avatar}>
            <Text style={styles.avatarText}>{initials}</Text>
          </View>
          {editing ? (
            <TextInput
              style={styles.nameInput}
              value={name}
              editable={!saving}
              onChangeText={setName}
              placeholder="Your full name"
              accessibilityLabel="Full name (optional)"
              placeholderTextColor={colors.neutral[300]}
            />
          ) : (
            <Text style={styles.profileName}>{nameParts.join(' ') || 'Candidate'}</Text>
          )}
          <Text style={styles.profileEmail}>
            {/* Email shown from auth — profile doesn't store email */}
            Member since {new Date(profile.created_at).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })}
          </Text>
        </View>

        {/* Stats */}
        <View style={styles.statsRow}>
          <View style={styles.statBox}>
            <Text testID="profile-current-streak" style={styles.statVal}>{activity.value?.streakCurrent ?? '—'}</Text>
            <Text style={styles.statLabel}>Day Streak</Text>
          </View>
          <View style={styles.statDivider} />
          <View style={styles.statBox}>
            <Text testID="profile-longest-streak" style={styles.statVal}>{activity.value?.streakLongest ?? '—'}</Text>
            <Text style={styles.statLabel}>Best Streak</Text>
          </View>
          <View style={styles.statDivider} />
          <View style={styles.statBox}>
            <Text style={styles.statVal}>{profile.daily_goal}</Text>
            <Text style={styles.statLabel}>Daily Goal</Text>
          </View>
        </View>
        <Text style={styles.activityNote}>{activity.refreshing ? 'Checking your MMI practice activity…' : activity.unavailable ? 'Your practice streak is unavailable. Refresh to try again.' : 'Practice streaks count completed MMI stations on consecutive UTC days.'}</Text>
        <Button label="Refresh activity" small variant="secondary" disabled={activity.refreshing} onPress={activity.refresh} style={styles.activityRefresh} />

        {/* Target university */}
        <Text style={styles.sectionLabel}>TARGET UNIVERSITY</Text>
        {editing ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.uniScroll}>
            <View style={styles.uniChips} accessibilityRole="radiogroup" accessibilityLabel="Target university">
              {UK_UNIVERSITIES.map(u => (
                <TouchableOpacity
                  key={u}
                  onPress={() => setUniversity(u)}
                  disabled={saving}
                  accessibilityRole="radio"
                  accessibilityLabel={`Target university: ${u}`}
                  aria-checked={university.trim().toLowerCase() === u.toLowerCase()}
                  accessibilityState={{ checked: university.trim().toLowerCase() === u.toLowerCase(), disabled: saving }}
                  style={[styles.uniChip, university.trim().toLowerCase() === u.toLowerCase() && styles.uniChipActive]}
                >
                  <Text style={[styles.uniChipText, university.trim().toLowerCase() === u.toLowerCase() && styles.uniChipTextActive]}>{u}</Text>
                </TouchableOpacity>
              ))}
            </View>
          </ScrollView>
        ) : (
          <Card style={styles.uniCard}>
            <Text style={styles.uniValue}>
              {profile.university_target ?? 'Not set — tap Edit to choose your target university'}
            </Text>
          </Card>
        )}

        {editing && (
          <Button
            label={saving ? 'Saving...' : 'Save Changes'}
            onPress={handleSave}
            loading={saving}
            style={{ marginTop: 20 }}
          />
        )}

        {canImportWorkbook && (
          <>
            <Text style={styles.sectionLabel}>CONTENT</Text>
            <TouchableOpacity onPress={() => router.push('/content-import' as never)} activeOpacity={0.8} accessibilityRole="button">
              <Card style={styles.adminRow} elevated>
                <Text style={styles.adminIcon} aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants">XL</Text>
                <Text style={styles.adminLabel}>Workbook Import</Text>
                <Text style={styles.chevron} aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants">›</Text>
              </Card>
            </TouchableOpacity>
          </>
        )}

        {/* Admin panel link */}
        {profile.is_admin && (
          <>
            <Text style={styles.sectionLabel}>ADMIN</Text>
            <TouchableOpacity onPress={() => router.push('/admin/questions')} activeOpacity={0.8} accessibilityRole="button">
              <Card style={styles.adminRow} elevated>
                <Text style={styles.adminIcon} aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants">QD</Text>
                <Text style={styles.adminLabel}>Question Desk</Text>
                <Text style={styles.chevron} aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants">›</Text>
              </Card>
            </TouchableOpacity>
          </>
        )}

        <Button label="Plans and billing" variant="secondary" onPress={() => router.push('/plans')} style={{ marginTop: 24 }} />

        {/* Sign out */}
        <Button
          label="Sign out"
          onPress={handleSignOut}
          variant="danger"
          disabled={signingOut}
          style={{ marginTop: 32 }}
        />
        {confirmingSignOut ? (
          <ConfirmAction
            title="Leave this browser session?"
            message="You will need the invited account credentials to enter again."
            confirmLabel="Sign out"
            destructive
            busy={signingOut}
            onConfirm={confirmSignOut}
            onCancel={() => setConfirmingSignOut(false)}
          />
        ) : null}

        <LegalFooter />
        <Text style={styles.version}>Interview Station · v1.0.0 · Beta</Text>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  activityNote: { ...text.bodySm, color: colors.neutral[600], marginBottom: 10 },
  activityRefresh: { alignSelf: 'flex-start', marginBottom: 24 },
  safe: { flex: 1, backgroundColor: colors.bg.primary },
  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: layout.screenPaddingH, paddingVertical: 12,
    borderBottomWidth: 1, borderBottomColor: colors.bg.tertiary,
  },
  backText: { ...text.labelMd, color: colors.primary[800], minWidth: 96, textTransform: 'uppercase' },
  headerTitle: { ...text.labelMd, color: colors.primary[800] },
  editText: { ...text.labelMd, color: colors.primary[800], width: 60, textAlign: 'right', textTransform: 'uppercase' },
  content: { paddingHorizontal: layout.screenPaddingH, paddingTop: 24, paddingBottom: 48 },

  avatarSection: { alignItems: 'center', marginBottom: 24 },
  avatar: {
    width: 80, height: 80, borderRadius: 2,
    backgroundColor: colors.primary[800],
    alignItems: 'center', justifyContent: 'center',
    marginBottom: 12,
  },
  avatarText: { ...text.displayLg, color: colors.bg.white },
  profileName: { ...text.headingLg, color: colors.primary[800] },
  profileEmail: { ...text.bodySm, color: colors.neutral[500], marginTop: 4 },
  nameInput: {
    ...text.headingMd,
    color: colors.primary[800],
    borderBottomWidth: 1.5, borderBottomColor: colors.teal[400],
    paddingVertical: 4, paddingHorizontal: 8, marginBottom: 4,
    textAlign: 'center',
  },

  statsRow: {
    flexDirection: 'row', backgroundColor: colors.bg.white,
    borderRadius: 2, padding: 16, marginBottom: 24,
    borderWidth: 1, borderColor: colors.bg.tertiary,
  },
  statBox: { flex: 1, alignItems: 'center' },
  statVal: { ...text.displayLg, color: colors.primary[800], fontVariant: ['tabular-nums'] },
  statLabel: { ...text.caption, color: colors.neutral[500], marginTop: 2 },
  statDivider: { width: 1, backgroundColor: colors.bg.tertiary, marginHorizontal: 8 },

  sectionLabel: { ...text.labelMd, color: colors.neutral[600], marginBottom: 10, marginTop: 8 },

  uniCard: { marginBottom: 8 },
  uniValue: { ...text.bodyMd, color: colors.primary[800] },
  uniScroll: { marginBottom: 8 },
  uniChips: { flexDirection: 'row', gap: 8, paddingVertical: 4, paddingRight: 16 },
  uniChip: {
    paddingVertical: 8, paddingHorizontal: 14, borderRadius: 2,
    borderWidth: 1.5, borderColor: colors.bg.tertiary,
    backgroundColor: colors.bg.white,
  },
  uniChipActive: { backgroundColor: colors.teal[400], borderColor: colors.teal[400] },
  uniChipText: { ...text.bodySm, color: colors.neutral[700] },
  uniChipTextActive: { color: colors.primary[900], fontFamily: 'SourceSans3_600SemiBold' },

  adminRow: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 8 },
  adminIcon: { ...text.labelMd, color: colors.primary[900], backgroundColor: colors.teal[400], padding: 8 },
  adminLabel: { ...text.headingSm, color: colors.primary[800], flex: 1 },
  chevron: { ...text.headingMd, color: colors.neutral[300], fontSize: 22 },

  version: { ...text.caption, color: colors.neutral[600], textAlign: 'center', marginTop: 24 },
});
