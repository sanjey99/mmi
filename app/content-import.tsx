import React, { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { Redirect, router } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Button } from '../src/components/ui/Button';
import { ConfirmAction } from '../src/components/feedback/ConfirmAction';
import { InlineNotice } from '../src/components/feedback/InlineNotice';
import { WorkbookImportApiError, createWorkbookImportApi, type WorkbookImportBatch, type WorkbookImportPreviewEntry } from '../src/features/workbookImport/client';
import { parseMmiWorkbook, type WorkbookImportIssue, type WorkbookStationDraft } from '../src/features/workbookImport/workbook';
import { pickFile } from '../src/lib/filePicker';
import { navigateBackOr } from '../src/lib/navigation';
import { supabase } from '../src/lib/supabase';
import { useAuthStore } from '../src/stores/authStore';
import { colors, layout, text } from '../src/theme';

type Notice = Readonly<{ title: string; message: string; tone: 'success' | 'warning' | 'error' }>;

function base64Bytes(value: string): ArrayBuffer {
  const binary = globalThis.atob?.(value);
  if (binary === undefined) throw new Error('base64_not_supported');
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes.buffer;
}
async function chooseWorkbookBytes(): Promise<{ name: string; bytes: ArrayBuffer } | null> {
  const mimeTypes = ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.xlsx'];
  const file = await pickFile(mimeTypes, 'base64');
  if (!file) return null;
  if (file.content.length > 26_666_668) throw new Error('invalid_workbook_file');
  return { name: file.name, bytes: base64Bytes(file.content) };
}
function newRequestId(): string {
  const candidate = globalThis.crypto?.randomUUID?.();
  if (!candidate) throw new Error('random_id_not_supported');
  return candidate;
}
function summary(entries: readonly WorkbookImportPreviewEntry[]) {
  return ['new', 'update', 'unchanged', 'archive', 'conflict'].map((change) => [change, entries.filter((entry) => entry.change === change).length] as const);
}

export default function ContentImportScreen() {
  const session = useAuthStore((state) => state.session);
  const api = useMemo(() => createWorkbookImportApi(supabase), []);
  const [access, setAccess] = useState<boolean | null>(null);
  const [drafts, setDrafts] = useState<readonly WorkbookStationDraft[]>([]);
  const [issues, setIssues] = useState<readonly WorkbookImportIssue[]>([]);
  const [preview, setPreview] = useState<readonly WorkbookImportPreviewEntry[]>([]);
  const [batches, setBatches] = useState<readonly WorkbookImportBatch[]>([]);
  const [label, setLabel] = useState('');
  const [draftRequest, setDraftRequest] = useState<{ id: string; label: string } | null>(null);
  const [savedCurrentPreview, setSavedCurrentPreview] = useState(false);
  const [showUnchanged, setShowUnchanged] = useState(false);
  const [excludedConflicts, setExcludedConflicts] = useState(0);
  const [panelCount, setPanelCount] = useState(0);
  const [loading, setLoading] = useState(false);
  const [busyBatch, setBusyBatch] = useState<string | null>(null);
  const [blockedDraft, setBlockedDraft] = useState<{ id: string; entries: readonly WorkbookImportPreviewEntry[] } | null>(null);
  const [confirming, setConfirming] = useState<WorkbookImportBatch | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);

  const reloadBatches = async () => {
    const next = await api.listBatches();
    setBatches(next);
  };
  useEffect(() => {
    let active = true;
    if (!session) { setAccess(false); return () => { active = false; }; }
    void api.hasAccess().then(async (allowed) => {
      if (!active) return;
      setAccess(allowed);
      if (!allowed) return;
      try {
        const saved = await api.listBatches();
        if (active) setBatches(saved);
      } catch {
        if (active) setNotice({ title: 'Saved batches not loaded', message: 'You can still preview a workbook. Reload batches when your connection returns.', tone: 'error' });
      }
    }).catch(() => {
      if (active) { setAccess(false); setNotice({ title: 'Import desk unavailable', message: 'Check your connection and try again.', tone: 'error' }); }
    });
    return () => { active = false; };
  }, [api, session]);

  if (!session) return <Redirect href="/(auth)/login" />;
  if (access === null) return <SafeAreaView style={styles.safe}><ActivityIndicator color={colors.teal[400]} style={styles.loading} /></SafeAreaView>;
  if (!access) return <SafeAreaView style={styles.safe}><View style={styles.content}><InlineNotice title="Content access required" message="This account cannot upload or publish question-bank workbooks." tone="warning" /></View></SafeAreaView>;

  const selectWorkbook = async () => {
    if (loading) return;
    setLoading(true); setNotice(null); setPreview([]); setIssues([]); setDrafts([]); setDraftRequest(null); setSavedCurrentPreview(false); setShowUnchanged(false); setExcludedConflicts(0); setPanelCount(0);
    try {
      const file = await chooseWorkbookBytes();
      if (!file) return;
      if (!file.name.toLowerCase().endsWith('.xlsx')) throw new Error('xlsx_required');
      const parsed = await parseMmiWorkbook(file.bytes);
      setDrafts(parsed.stations);
      setIssues(parsed.issues);
      setPanelCount(parsed.panels.length);
      setLabel(file.name.replace(/\.xlsx$/i, '').slice(0, 200));
      if (!parsed.stations.length) {
        setNotice({ title: 'No stations to preview', message: 'Fix the workbook issues and upload it again.', tone: 'warning' });
        return;
      }
      const nextPreview = await api.preview(parsed.stations);
      setPreview(nextPreview);
      const blockers = parsed.issues.filter((issue) => issue.severity === 'error').length;
      const conflictCount = nextPreview.filter((entry) => entry.change === 'conflict').length;
      const summaryText = conflictCount
        ? 'Correct the listed conflicts and upload the workbook again.'
        : 'The stations were checked against the current question bank.';
      setNotice({
        title: conflictCount ? 'Workbook needs corrections' : 'Workbook previewed',
        message: [
          summaryText,
          conflictCount && conflictCount < nextPreview.length ? 'You can also exclude those stations and preview the rest.' : '',
          blockers ? `Workbook rows with errors were excluded (${blockers}).` : '',
        ].filter(Boolean).join(' '),
        tone: conflictCount || blockers ? 'warning' : 'success',
      });
    } catch {
      setNotice({ title: 'Workbook not previewed', message: 'The file could not be read. Check that it is the supplied .xlsx workbook and is within the upload size limit.', tone: 'error' });
    } finally { setLoading(false); }
  };
  const saveDraft = async () => {
    const effective = preview.some((entry) => entry.change === 'new' || entry.change === 'update' || entry.change === 'archive');
    if (loading || savedCurrentPreview || !drafts.length || !preview.length || !label.trim() || !effective || preview.some((entry) => entry.change === 'conflict')) return;
    setLoading(true); setNotice(null);
    try {
      const normalizedLabel = label.trim();
      const request = draftRequest?.label === normalizedLabel ? draftRequest : { id: newRequestId(), label: normalizedLabel };
      setDraftRequest(request);
      const saved = await api.saveDraft(drafts, preview, normalizedLabel, request.id);
      setBatches((current) => [saved, ...current.filter((batch) => batch.id !== saved.id)]);
      setSavedCurrentPreview(true);
      setNotice({ title: 'Draft batch saved', message: 'Review it below, then publish the entire batch when it is ready.', tone: 'success' });
    } catch (error) {
      const message = error instanceof WorkbookImportApiError && error.kind === 'conflict'
        ? 'The current content changed. Upload and preview the workbook again before saving.'
        : 'The draft could not be saved. Check your connection and retry. This retry uses the same request safely.';
      setNotice({ title: 'Draft batch not saved', message, tone: 'error' });
    } finally { setLoading(false); }
  };
  const excludeConflictingStations = async () => {
    const conflictedIds = new Set(preview.filter((entry) => entry.change === 'conflict').map((entry) => entry.stationId));
    const reviewed = drafts.filter((draft) => !conflictedIds.has(draft.station.stationId));
    if (!conflictedIds.size || !reviewed.length || loading) return;
    setLoading(true); setNotice(null);
    try {
      const nextPreview = await api.preview(reviewed);
      setDrafts(reviewed); setPreview(nextPreview); setDraftRequest(null); setSavedCurrentPreview(false);
      setExcludedConflicts((current) => current + conflictedIds.size);
      setNotice({ title: 'Conflicting stations excluded', message: `${conflictedIds.size} stations were excluded. The remaining ${nextPreview.length} stations were re-previewed against current storage.`, tone: 'warning' });
    } catch {
      setNotice({ title: 'Remaining stations not re-previewed', message: 'No draft was saved. Check your connection and retry.', tone: 'error' });
    } finally { setLoading(false); }
  };
  const reviewDraft = async (batch: WorkbookImportBatch) => {
    if (busyBatch) return;
    setBusyBatch(batch.id); setConfirming(null); setNotice(null);
    try {
      const entries = await api.previewBatch(batch.id);
      if (entries.some((entry) => entry.change === 'conflict')) {
        setBlockedDraft({ id: batch.id, entries });
        setNotice({ title: 'Draft needs corrections', message: 'Review the conflicts listed in the saved batch, then correct the workbook and upload it again.', tone: 'warning' });
        return;
      }
      setBlockedDraft(null);
      setConfirming(batch);
    } catch (error) {
      const stale = error instanceof WorkbookImportApiError && error.kind === 'conflict';
      if (stale) setBlockedDraft(null);
      setNotice({ title: stale ? 'Draft needs a new preview' : 'Draft could not be checked', message: stale
        ? 'The question bank changed after this draft was saved. Upload the workbook again to review the changes.'
        : 'The draft could not be checked. Reload the batches and try again.', tone: stale ? 'warning' : 'error' });
    } finally { setBusyBatch(null); }
  };
  const publish = async (batch: WorkbookImportBatch) => {
    if (busyBatch) return;
    setBusyBatch(batch.id); setConfirming(null); setNotice(null);
    try {
      const saved = await api.publish(batch.id);
      setBatches((current) => current.map((item) => item.id === saved.id ? saved : item));
      setNotice({ title: 'Batch published', message: 'The published stations are available for future practice.', tone: 'success' });
    } catch (error) {
      const message = error instanceof WorkbookImportApiError && error.kind === 'conflict'
        ? 'Content changed after the preview. Upload and preview the workbook again before publishing.'
        : 'The batch could not be published. Check your connection and retry.';
      setNotice({ title: 'Batch not published', message, tone: 'error' });
    } finally { setBusyBatch(null); }
  };

  return <SafeAreaView style={styles.safe}>
    <View style={styles.header}><TouchableOpacity onPress={() => navigateBackOr(router, '/profile')} accessibilityRole="button"><Text style={styles.back}>Back to profile</Text></TouchableOpacity><Text style={styles.headerTitle}>CONTENT IMPORT</Text><View style={styles.spacer} /></View>
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.eyebrow}>COFOUNDER CONTENT DESK</Text><Text style={styles.title}>Upload a question-bank workbook</Text>
      <Text style={styles.copy}>Upload the existing Excel format. Every station is compared with the current question bank before a draft is saved.</Text>
      {notice ? <InlineNotice {...notice} /> : null}
      <Button label="Choose .xlsx workbook" onPress={() => void selectWorkbook()} loading={loading} />
      {issues.length ? <View style={styles.section}><Text style={styles.sectionTitle}>Workbook checks</Text>{issues.map((issue, index) => <Text key={`${issue.sheet}-${issue.row}-${index}`} style={issue.severity === 'error' ? styles.issue : styles.warning}>{issue.severity === 'error' ? 'Blocker' : 'Warning'} · {issue.sheet}, row {issue.row}. {issue.message}</Text>)}</View> : null}
      {preview.length ? <><View style={styles.section}><Text style={styles.sectionTitle}>Current storage comparison</Text>{summary(preview).map(([change, count]) => <Text key={change} style={styles.summary}>{change}. {count}</Text>)}{excludedConflicts ? <Text style={styles.summary}>Excluded after review. {excludedConflicts}</Text> : null}</View>
        {preview.filter((entry) => showUnchanged || entry.change !== 'unchanged').map((entry) => <View key={entry.stationId} style={styles.entry}><Text style={styles.entryTitle}>{entry.stationId} · {entry.change}</Text>{entry.details.map((detail) => <Text key={detail} style={styles.detail}>{detail}</Text>)}</View>)}
        {preview.some((entry) => entry.change === 'unchanged') ? <Button label={showUnchanged ? 'Hide unchanged stations' : 'Show unchanged stations'} small variant="secondary" onPress={() => setShowUnchanged((current) => !current)} /> : null}
        {preview.some((entry) => entry.change === 'conflict') && preview.some((entry) => entry.change !== 'conflict') ? <Button label="Exclude conflicting stations and re-preview" small variant="secondary" onPress={() => void excludeConflictingStations()} loading={loading} /> : null}
        <TextInput value={label} onChangeText={setLabel} editable={!loading} style={styles.input} placeholder="Batch name" placeholderTextColor={colors.neutral[500]} accessibilityLabel="Batch name" />
        <Button label={savedCurrentPreview ? 'Draft saved for this preview' : 'Save batch as draft'} onPress={() => void saveDraft()} loading={loading} disabled={!label.trim() || savedCurrentPreview || preview.some((entry) => entry.change === 'conflict') || preview.every((entry) => entry.change === 'unchanged')} />
      </> : null}
      <View style={styles.section}><Text style={styles.sectionTitle}>Saved batch drafts</Text><Button label="Reload batches" small variant="secondary" onPress={() => void reloadBatches().catch(() => setNotice({ title: 'Batches not reloaded', message: 'Try again shortly.', tone: 'error' }))} />
        {batches.map((batch) => {
          const blocked = batch.status === 'draft' && blockedDraft?.id === batch.id;
          const entries = blocked ? blockedDraft.entries : batch.entries;
          const changes = entries.filter((entry) => entry.change !== 'unchanged');
          return <View key={batch.id} style={styles.entry}>
            <Text style={styles.entryTitle}>{batch.label}</Text>
            <Text style={styles.detail}>{batch.status} · {changes.length} {blocked ? 'stations to review' : 'changes'} · {batch.createdAt.slice(0, 10)}</Text>
            {changes.map((entry) => <Text key={entry.stationId} style={entry.change === 'conflict' ? styles.issue : styles.detail}>{entry.stationId} · {entry.change}. {entry.details.join(' ')}</Text>)}
            {batch.status === 'draft' ? <Button label={blocked ? 'Recheck draft' : 'Publish whole batch'} small onPress={() => void reviewDraft(batch)} disabled={busyBatch !== null} /> : null}
          </View>;
        })}
      </View>
      <View style={styles.section}><Text style={styles.sectionTitle}>Workbook actions</Text><Text style={styles.detail}>Use action=archive on the station row to remove that station from future practice. Use replace on a sub-question with the same station and question ID to revise a question while preserving its history.</Text>{panelCount ? <Text style={styles.detail}>{panelCount} panel rows were found. They belong in the Panel Library and are not included in this station batch.</Text> : null}</View>
      {confirming ? <ConfirmAction title="Publish this complete batch?" message={`This publishes ${confirming.entries.filter((entry) => entry.change !== 'unchanged').length} station changes. Explicit archive rows stop those stations appearing in future practice.`} confirmLabel="Publish batch" busy={busyBatch === confirming.id} onConfirm={() => void publish(confirming)} onCancel={() => setConfirming(null)} /> : null}
    </ScrollView>
  </SafeAreaView>;
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg.primary }, loading: { flex: 1 }, header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: layout.screenPaddingH, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: colors.bg.tertiary }, back: { ...text.bodySm, color: colors.primary[800] }, headerTitle: { ...text.headingSm, color: colors.primary[900] }, spacer: { width: 104 }, content: { padding: layout.screenPaddingH, gap: 16 }, eyebrow: { ...text.labelMd, color: colors.teal[600] }, title: { ...text.displayLg, color: colors.primary[900] }, copy: { ...text.bodyMd, color: colors.neutral[700] }, section: { gap: 8, paddingTop: 12 }, sectionTitle: { ...text.headingSm, color: colors.primary[900] }, issue: { ...text.bodySm, color: colors.error }, warning: { ...text.bodySm, color: colors.warning }, summary: { ...text.bodySm, color: colors.neutral[700], textTransform: 'capitalize' }, entry: { borderWidth: 1, borderColor: colors.bg.tertiary, backgroundColor: colors.bg.white, padding: 12, gap: 5 }, entryTitle: { ...text.headingSm, color: colors.primary[900] }, detail: { ...text.bodySm, color: colors.neutral[700] }, input: { borderWidth: 1, borderColor: colors.primary[800], backgroundColor: colors.bg.white, padding: 14, color: colors.primary[900], ...text.bodyMd },
});
