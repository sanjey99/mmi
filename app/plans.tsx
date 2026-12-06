import { useEffect, useState } from 'react';
import { Link, router } from 'expo-router';
import { Linking, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { InlineNotice } from '../src/components/feedback/InlineNotice';
import { LegalFooter } from '../src/components/legal/LegalFooter';
import { Button } from '../src/components/ui/Button';
import { createBillingClient, type BillingPlan } from '../src/features/billing/client';
import { publicConfig } from '../src/lib/publicConfig';
import { supabase } from '../src/lib/supabase';
import { useAuthStore } from '../src/stores/authStore';
import { colors, text } from '../src/theme';

const billingEnabled = publicConfig.billingEnabled === 'true';
const billing = createBillingClient((name, options) => supabase.functions.invoke(name, options));

const plans = [
  { id: 'starter', name: 'Starter', price: '£7.99', allowance: '15 questions (3 stations) a day', detail: null },
  { id: 'plus', name: 'Plus', price: '£12.99', allowance: '30 questions (6 stations) a day', detail: null },
  { id: 'unlimited', name: 'Unlimited', price: '£17.99', allowance: 'Unlimited questions and stations', detail: 'AI feedback depends on shared scoring capacity.' },
] as const;

type Notice = { title: string; message?: string; tone?: 'info' | 'success' | 'warning' | 'error' };
type BillingStatus = Awaited<ReturnType<typeof billing.status>>;

const checkoutNotices = {
  trial_used: { title: 'Trial already used', message: 'You can subscribe without a trial.' },
  try_later: { title: 'Checkout is temporarily unavailable', message: 'Try again shortly.' },
  checkout_in_progress: { title: 'A checkout is already open', message: 'Cancel it before choosing a different plan.' },
} satisfies Record<string, Notice>;

function PlanPrice({ plan }: { plan: typeof plans[number] }) {
  return (
    <>
      <Text accessibilityRole="header" style={styles.planTitle}>{plan.name}</Text>
      <Text style={styles.price}>{plan.price} / month</Text>
      <Text style={styles.body}>{plan.allowance}</Text>
      {plan.detail ? <Text style={styles.body}>{plan.detail}</Text> : null}
    </>
  );
}

function PlanActions({ email }: { email: string }) {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<BillingStatus>();
  const [notice, setNotice] = useState<Notice>();
  const [waitlist, setWaitlist] = useState(false);
  const [joined, setJoined] = useState(false);
  const [marketingOptIn, setMarketingOptIn] = useState(false);
  const [trial, setTrial] = useState(true);
  const [openCheckout, setOpenCheckout] = useState(false);

  useEffect(() => {
    let active = true;
    void billing.status().then((data) => {
      if (active) setStatus(data);
    }).catch(() => {
      if (active) setNotice({ title: 'Could not load your subscription', tone: 'warning' });
    });
    return () => { active = false; };
  }, []);

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setNotice(undefined);
    try {
      await action();
    } catch {
      setNotice({ title: 'Your request could not be completed', message: 'Please try again.', tone: 'error' });
    } finally {
      setBusy(false);
    }
  }

  async function startCheckout(plan: BillingPlan) {
    const checkout = await billing.checkout(plan, trial);
    if ('url' in checkout) {
      await Linking.openURL(checkout.url);
    } else if (checkout.result === 'waitlist') {
      setWaitlist(true);
    } else if (checkout.result === 'manage_subscription' || checkout.result === 'refresh_status') {
      const current = await billing.status();
      setStatus(current);
      if (!current.canManage) setNotice({ title: 'Your checkout is still processing' });
    } else {
      if (checkout.result === 'trial_used') setTrial(false);
      if (checkout.result === 'checkout_in_progress') setOpenCheckout(true);
      setNotice(checkoutNotices[checkout.result]);
    }
  }

  async function joinWaitlist() {
    const { error } = await supabase.rpc('join_mmi_billing_waitlist', { p_marketing_opt_in: marketingOptIn });
    if (error) throw error;
    setJoined(true);
  }

  const currentPlan = plans.find(plan => plan.id === status?.plan);
  return (
    <>
      {notice ? <InlineNotice {...notice} /> : null}
      <Button label="Check billing status" variant="secondary" disabled={busy} onPress={() => void run(async () => {
        setStatus(await billing.status());
      })} />
      {status?.canManage ? (
        <View style={styles.card}>
          <Text style={styles.body}>{currentPlan ? `Your plan is ${currentPlan.name}.` : 'You have a Stripe subscription.'}</Text>
          {status.status === 'active' || status.status === 'trialing' ? (
            <Button label="Continue to practice" onPress={() => router.push('/(tabs)/practice')} />
          ) : null}
          <Button label="Manage subscription" disabled={busy} onPress={() => void run(async () => Linking.openURL(await billing.portal()))} />
        </View>
      ) : null}
      {waitlist ? (
        <View style={styles.card}>
          <Text accessibilityRole="header" style={styles.planTitle}>Paid places are full</Text>
          {joined ? <InlineNotice title="You’re on the waitlist" tone="success" /> : (
            <>
              <Text style={styles.body}>Join with your verified email, {email}, to hear when a place is available.</Text>
              <View style={styles.switchRow}>
                <Switch accessibilityLabel="Also email me Interview Station news" value={marketingOptIn} onValueChange={setMarketingOptIn} disabled={busy} />
                <Text style={styles.body}>Also email me Interview Station news (optional)</Text>
              </View>
              <Button label="Join the waitlist" disabled={busy} onPress={() => void run(joinWaitlist)} />
            </>
          )}
        </View>
      ) : null}
      {!status?.canManage && !waitlist ? (
        <View style={styles.switchRow}>
          <Switch accessibilityLabel="Start with a three-day trial" value={trial} onValueChange={setTrial} disabled={busy} />
          <Text style={styles.body}>Start with a three-day trial</Text>
        </View>
      ) : null}
      {!waitlist && !status?.canManage && (openCheckout || status?.checkoutState === 'open') ? (
        <Button label="Cancel open checkout" variant="secondary" disabled={busy} onPress={() => void run(async () => {
          await billing.cancelCheckout();
          setStatus(await billing.status());
          setOpenCheckout(false);
        })} />
      ) : null}
      {plans.map(plan => (
        <View key={plan.id} style={styles.card}>
          <PlanPrice plan={plan} />
          {!status?.canManage && !waitlist ? <Button label={`Choose ${plan.name}`} disabled={busy} onPress={() => void run(() => startCheckout(plan.id))} /> : null}
        </View>
      ))}
    </>
  );
}

export default function PlansScreen() {
  const user = useAuthStore(state => state.session?.user);

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView contentContainerStyle={styles.content}>
        <Link href="/" style={styles.back}>Back to Interview Station</Link>
        <Text accessibilityRole="header" style={styles.title}>Practice plans</Text>
        <Text style={styles.body}>Daily allowances reset at midnight UTC. Each plan renews monthly until cancelled. One three-day trial per eligible customer. A card is required, and Stripe charges the monthly price unless you cancel before the trial ends.</Text>
        <Link href="/terms" style={styles.back}>Subscription terms and cancellation</Link>
        {billingEnabled && user?.email ? <PlanActions key={user.id} email={user.email} /> : (
          <>
            <InlineNotice title={billingEnabled ? 'Sign in to choose a plan' : 'Online subscriptions are currently unavailable'} />
            {billingEnabled ? <Button label="Sign in" onPress={() => router.push('/(auth)/login')} /> : null}
            {plans.map(plan => <View key={plan.id} style={styles.card}><PlanPrice plan={plan} /></View>)}
          </>
        )}
        <LegalFooter />
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg.primary },
  content: { gap: 16, padding: 24, maxWidth: 660, width: '100%', alignSelf: 'center' },
  back: { ...text.bodySm, color: colors.primary[800], textDecorationLine: 'underline' },
  title: { ...text.headingLg, color: colors.primary[900] },
  card: { gap: 12, backgroundColor: colors.bg.white, borderWidth: 1, borderColor: colors.neutral[100], padding: 20 },
  planTitle: { ...text.headingMd, color: colors.primary[900] },
  price: { ...text.headingSm, color: colors.primary[900] },
  body: { ...text.bodySm, color: colors.neutral[700], flexShrink: 1 },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
});
