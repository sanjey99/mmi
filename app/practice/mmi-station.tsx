import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ConfirmAction } from '../../src/components/feedback/ConfirmAction';
import { InlineNotice } from '../../src/components/feedback/InlineNotice';
import { RubricChecklist } from '../../src/components/mmi/RubricChecklist';
import { Button } from '../../src/components/ui/Button';
import {
  CandidateMmiApiError,
  createCandidateMmiApi,
  type CandidateMmiFeedback,
  type CandidateMmiServerProjection,
  type CandidateMmiStationResult,
} from '../../src/features/candidateMmi/api';
import { createCandidateMmiRunner } from '../../src/features/candidateMmi/runner';
import { isPracticeScope } from '../../src/features/candidateMmi/types';
import { getCandidateMmiFeedbackDisplayAssessment } from '../../src/features/candidateMmi/feedbackDisplay';
import { createCandidateMmiScoringApi } from '../../src/features/candidateMmi/scoringApi';
import { scoreCandidateMmiResponses } from '../../src/features/candidateMmi/scoringQueue';
import {
  candidateMmiScoringFailureMessage,
  summarizeCandidateMmiAssessment,
} from '../../src/features/candidateMmi/scoringSummary';
import { createBrowserSpeechPort } from '../../src/features/candidateMmi/speechPort';
import {
  CANDIDATE_MMI_TRANSCRIPT_MAX_CODE_POINTS,
  createTranscriptState,
  reduceTranscript,
  type CandidateMmiTranscriptAction,
  type CandidateMmiTranscriptState,
} from '../../src/features/candidateMmi/transcript';
import type {
  CandidateMmiPromptOrder,
  CandidateMmiSpeechPort,
  CandidateMmiSpeechRecognitionConstructor,
  CandidateMmiSpeechStatus,
} from '../../src/features/candidateMmi/types';
import { supabase } from '../../src/lib/supabase';
import { colors, corridorTypography } from '../../src/theme';

type CandidateApi = ReturnType<typeof createCandidateMmiApi>;
type CandidateRunner = ReturnType<typeof createCandidateMmiRunner>;
type CandidateScoringApi = ReturnType<typeof createCandidateMmiScoringApi>;
type PendingResponseCompletion = Readonly<{
  phaseKey: string;
  action: 'submit' | 'skip' | 'timer';
  transcript: string;
  finalizationKey: string;
}>;
type ClockAnchor = Readonly<{
  phaseKey: string;
  serverNowMs: number;
  phaseEndsAtMs: number;
  monotonicStartedAt: number;
}>;
type SpeechHost = typeof globalThis &
  Readonly<{
    SpeechRecognition?: CandidateMmiSpeechRecognitionConstructor;
    webkitSpeechRecognition?: CandidateMmiSpeechRecognitionConstructor;
  }>;

const CHECKPOINT_DEBOUNCE_MS = 2_000;
const FEEDBACK_POLL_MS = 3_000;
const FEEDBACK_POLL_LIMIT_MS = 60_000;
const MMI_PROMPT_ORDERS = Object.freeze([1, 2, 3, 4, 5] as const);
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function monotonicNow(): number {
  return performance.now();
}

function phaseKey(value: CandidateMmiServerProjection): string {
  return `${value.sessionId}:${value.phase}:${value.phaseStartedAt}`;
}

function responseIdentity(
  value: CandidateMmiServerProjection | null,
): string | null {
  return value?.phase === 'response'
    ? `${value.sessionId}:${value.promptOrder}:${value.phaseStartedAt}`
    : null;
}

function createClockAnchor(value: CandidateMmiServerProjection): ClockAnchor | null {
  if (value.phaseEndsAt === null) return null;
  const serverNowMs = Date.parse(value.serverNow);
  const phaseEndsAtMs = Date.parse(value.phaseEndsAt);
  if (!Number.isFinite(serverNowMs) || !Number.isFinite(phaseEndsAtMs)) return null;
  return Object.freeze({
    phaseKey: phaseKey(value),
    serverNowMs,
    phaseEndsAtMs,
    monotonicStartedAt: monotonicNow(),
  });
}

function secondsRemaining(anchor: ClockAnchor | null): number {
  if (anchor === null) return 0;
  const trustedNowMs = anchor.serverNowMs + (monotonicNow() - anchor.monotonicStartedAt);
  return Math.max(0, Math.ceil((anchor.phaseEndsAtMs - trustedNowMs) / 1_000));
}

function formatSeconds(value: number): string {
  return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, '0')}`;
}

function createFinalizationKey(): string {
  const capability = globalThis.crypto;
  if (typeof capability?.randomUUID !== 'function')
    throw new Error('Secure finalization IDs are unavailable.');
  return capability.randomUUID();
}

function finalizationKeyForResponse(
  sessionId: string,
  promptOrder: CandidateMmiPromptOrder,
  volatileKeys: Map<string, string>,
): string {
  const storageKey = `candidate-mmi-finalization:${sessionId}:${promptOrder}`;
  try {
    const existing = globalThis.sessionStorage?.getItem(storageKey);
    if (existing && UUID_PATTERN.test(existing)) return existing;
    const created = createFinalizationKey();
    globalThis.sessionStorage?.setItem(storageKey, created);
    return created;
  } catch {
    const existing = volatileKeys.get(storageKey);
    if (existing) return existing;
    const created = createFinalizationKey();
    volatileKeys.set(storageKey, created);
    return created;
  }
}

function speechStatusMessage(status: CandidateMmiSpeechStatus): string {
  if (status === 'listening') return 'Listening — live words appear below.';
  if (status === 'restarting') return 'Reconnecting the microphone…';
  if (status === 'unsupported')
    return 'Speech recognition is not supported here. Manual typing remains available.';
  if (status === 'permission_denied')
    return 'Microphone permission was denied. Manual typing remains available.';
  if (status === 'unavailable')
    return 'Microphone transcription is unavailable. Manual typing remains available.';
  return 'Microphone paused. Manual typing remains available.';
}

function feedbackIsTerminal(feedback: readonly CandidateMmiFeedback[]): boolean {
  return feedback.every(
    (item) => item.status !== 'pending' && item.status !== 'in_progress',
  );
}

function retryablePromptOrders(feedback: readonly CandidateMmiFeedback[] | null): readonly CandidateMmiPromptOrder[] {
  return feedback === null
    ? MMI_PROMPT_ORDERS
    : feedback
      .filter((item) => item.status === 'pending' || item.status === 'failed')
      .map((item) => item.promptOrder);
}

function FeedbackCard({ item, scoringInProgress = false, retryAvailable = false }: Readonly<{ item: CandidateMmiFeedback; scoringInProgress?: boolean; retryAvailable?: boolean }>) {
  const assessment = getCandidateMmiFeedbackDisplayAssessment(item);
  const rubricSummary = assessment?.schemaVersion === 3 || assessment?.schemaVersion === 4
    ? summarizeCandidateMmiAssessment(assessment)
    : null;
  return (
    <View style={styles.feedbackCard}>
      {rubricSummary && (assessment?.schemaVersion === 3 || assessment?.schemaVersion === 4) ? (
          <>
            <Text style={styles.score}>Question {item.promptOrder} · {assessment.questionScorePct}%</Text>
            <RubricChecklist criteria={assessment.criteria} />
            <Text style={styles.feedbackHeading}>{assessment.schemaVersion === 4 ? 'Demonstrated well' : 'Covered'}</Text>
            {rubricSummary.covered.length > 0 ? rubricSummary.covered.map((criterion) => (
              <Text key={criterion.criterionId} style={styles.feedbackText}>• {criterion.bulletText}</Text>
            )) : <Text style={styles.feedbackText}>{assessment.schemaVersion === 4 ? 'No criterion reached good demonstration yet. Use the feedback above to build on your answer.' : 'No rubric points were achieved.'}</Text>}
            <Text style={styles.feedbackHeading}>Next time</Text>
            {rubricSummary.nextTime.length > 0 ? rubricSummary.nextTime.map((criterion) => (
              <Text key={criterion.criterionId} style={styles.feedbackText}>• {criterion.bulletText}</Text>
            )) : <Text style={styles.feedbackText}>{assessment.schemaVersion === 4 ? 'Every criterion reached excellent demonstration.' : 'Every rubric point was achieved.'}</Text>}
          </>
      ) : assessment && item.legacy && 'overallPct' in assessment ? (
        <>
          <Text style={styles.score}>Question {item.promptOrder} · Legacy score {assessment.overallPct}%</Text>
          <Text style={styles.feedbackText}>Recorded with legacy rubric version {assessment.rubricVersion}; checklist detail is unavailable.</Text>
        </>
      ) : (
        <>
        <Text style={styles.score}>Question {item.promptOrder}</Text>
        <Text style={styles.feedbackText}>
          {item.status === 'no_response'
            ? 'No response was saved. A compatible rubric result is unavailable for this question.'
            : item.status === 'pending' || item.status === 'in_progress'
              ? 'Feedback is being prepared…'
              : item.status === 'failed'
                ? scoringInProgress ? 'Evaluation is still in progress. Any remaining failures can be retried when it finishes.' : retryAvailable
                  ? 'AI scoring could not complete for this answer. Retry AI scoring to try again.'
                  : 'AI scoring could not complete for this answer.'
              : item.status === 'feedback_unavailable'
                ? 'Feedback is unavailable because the temporary transcript expired before scoring completed. Start a new station to try this question again.'
              : 'Feedback is unavailable for this response.'}
        </Text>
        </>
      )}
    </View>
  );
}

export default function CandidateMmiStationScreen() {
  const { sessionId: routeSessionId, scope: routeScope, resultOnly: routeResultOnly } = useLocalSearchParams<{ sessionId?: string; scope?: string; resultOnly?: string }>();
  const sessionId = typeof routeSessionId === 'string' ? routeSessionId : '';
  const validScope = isPracticeScope(routeScope);
  const scope = validScope ? routeScope : 'all';
  const resultOnly = routeResultOnly === 'true';
  const invalidRouteLink = (routeSessionId !== undefined && !UUID_PATTERN.test(sessionId))
    || (routeScope !== undefined && !validScope)
    || (routeResultOnly !== undefined && routeResultOnly !== 'true' && routeResultOnly !== 'false')
    || (resultOnly && !sessionId);
  const apiRef = useRef<CandidateApi | null>(null);
  const runnerRef = useRef<CandidateRunner | null>(null);
  const scoringRef = useRef<CandidateScoringApi | null>(null);
  const speechPortRef = useRef<CandidateMmiSpeechPort | null>(null);
  const projectionRef = useRef<CandidateMmiServerProjection | null>(null);
  const transcriptRef = useRef<CandidateMmiTranscriptState | null>(null);
  const anchorRef = useRef<ClockAnchor | null>(null);
  const openedSessionRef = useRef<string | null>(null);
  const expiringPhaseRef = useRef<string | null>(null);
  const pendingResponseCompletionRef = useRef<PendingResponseCompletion | null>(null);
  const frozenResponseRef = useRef<string | null>(null);
  const checkpointTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const checkpointInFlightRef = useRef<Promise<void> | null>(null);
  const checkpointQueuedRef = useRef(false);
  const volatileFinalizationKeysRef = useRef(new Map<string, string>());
  const completedScoringSessionRef = useRef<string | null>(null);
  const retainedResultGenerationRef = useRef(0);
  const retainedScoringGenerationRef = useRef<number | null>(null);
  const [projection, setProjection] = useState<CandidateMmiServerProjection | null>(null);
  const [retainedResult, setRetainedResult] = useState<CandidateMmiStationResult | null>(null);
  const [transcript, setTranscript] = useState<CandidateMmiTranscriptState | null>(null);
  const [feedback, setFeedback] = useState<readonly CandidateMmiFeedback[] | null>(null);
  const [feedbackMessage, setFeedbackMessage] = useState<string | null>(null);
  const [scoringInProgress, setScoringInProgress] = useState(false);
  const [scoringFailureMessage, setScoringFailureMessage] = useState<string | null>(null);
  const [speechStatus, setSpeechStatus] = useState<CandidateMmiSpeechStatus>('idle');
  const [preflightStatus, setPreflightStatus] = useState<CandidateMmiSpeechStatus>('idle');
  const [testingMicrophone, setTestingMicrophone] = useState(false);
  const [starting, setStarting] = useState(false);
  const [tick, setTick] = useState(0);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [restorationRevision, setRestorationRevision] = useState(0);
  const [advanceFailed, setAdvanceFailed] = useState(false);
  const [responseAction, setResponseAction] = useState<'submit' | 'skip' | 'timer' | null>(null);
  const [leaveOpen, setLeaveOpen] = useState(false);
  const [leaving, setLeaving] = useState(false);

  const api = useCallback((): CandidateApi => {
    if (apiRef.current === null) apiRef.current = createCandidateMmiApi(supabase);
    return apiRef.current;
  }, []);

  const runner = useCallback((): CandidateRunner => {
    if (runnerRef.current === null) runnerRef.current = createCandidateMmiRunner(api());
    return runnerRef.current;
  }, [api]);

  const scoringApi = useCallback((): CandidateScoringApi => {
    if (scoringRef.current === null) {
      scoringRef.current = createCandidateMmiScoringApi((name, options) =>
        supabase.functions.invoke(name, options),
      );
    }
    return scoringRef.current;
  }, []);

  const speechPort = useCallback((): CandidateMmiSpeechPort => {
    if (speechPortRef.current === null) {
      const host = globalThis as SpeechHost;
      speechPortRef.current = createBrowserSpeechPort({
        SpeechRecognition: host.SpeechRecognition,
        webkitSpeechRecognition: host.webkitSpeechRecognition,
      });
    }
    return speechPortRef.current;
  }, []);

  const dispatchTranscript = useCallback((action: CandidateMmiTranscriptAction) => {
    const current = transcriptRef.current;
    if (current === null) return;
    const next = reduceTranscript(current, action);
    transcriptRef.current = next;
    setTranscript(next);
  }, []);

  const acceptProjection = useCallback(
    (nextProjection: CandidateMmiServerProjection) => {
      const previousIdentity = responseIdentity(projectionRef.current);
      const nextIdentity = responseIdentity(nextProjection);
      if (previousIdentity && previousIdentity !== nextIdentity)
        void speechPort().stop({ responseIdentity: previousIdentity });
      projectionRef.current = nextProjection;
      anchorRef.current = createClockAnchor(nextProjection);
      expiringPhaseRef.current = null;
      setAdvanceFailed(false);
      setProjection(nextProjection);
      setTick(0);
      if (nextProjection.phase === 'response') {
        const restored = createTranscriptState(
          nextIdentity!,
          nextProjection.draftTranscript,
          nextProjection.draftRevision,
        );
        transcriptRef.current = restored;
        frozenResponseRef.current = null;
        setTranscript(restored);
        setSpeechStatus(speechPort().getCapability().supported ? 'idle' : 'unsupported');
      } else {
        transcriptRef.current = null;
        setTranscript(null);
      }
    },
    [speechPort],
  );

  const beginSpeech = useCallback(async () => {
    const currentProjection = projectionRef.current;
    if (currentProjection?.phase !== 'response') return;
    const identity = responseIdentity(currentProjection)!;
    if (frozenResponseRef.current === identity) return;
    await speechPort().start({
      responseIdentity: identity,
      onFinalFragment: (value) => {
        if (frozenResponseRef.current === identity) return;
        dispatchTranscript({ type: 'finalFragment', responseIdentity: identity, text: value });
      },
      onInterimText: (value) => {
        if (frozenResponseRef.current === identity) return;
        dispatchTranscript({ type: 'interim', responseIdentity: identity, text: value });
      },
      onStatus: setSpeechStatus,
    });
  }, [dispatchTranscript, speechPort]);

  useEffect(() => {
    const pending = pendingResponseCompletionRef.current;
    if (pending && (projection === null || pending.phaseKey !== phaseKey(projection))) {
      pendingResponseCompletionRef.current = null;
    }
  }, [projection]);

  const flushCheckpoint = useCallback((): Promise<void> => {
    const currentProjection = projectionRef.current;
    const currentTranscript = transcriptRef.current;
    const identity = responseIdentity(currentProjection);
    if (
      currentProjection?.phase !== 'response' ||
      currentTranscript === null ||
      currentTranscript.responseIdentity !== identity ||
      currentTranscript.frozen ||
      !currentTranscript.dirty
    ) return Promise.resolve();
    if (checkpointInFlightRef.current) {
      checkpointQueuedRef.current = true;
      return checkpointInFlightRef.current;
    }
    const textAtRequest = currentTranscript.committedText;
    const revisionAtRequest = currentTranscript.revision + 1;
    const request = runner()
      .checkpoint({ transcript: textAtRequest, revision: revisionAtRequest })
      .then((acknowledgement) => {
        dispatchTranscript({
          type: 'acceptedCheckpoint',
          responseIdentity: identity!,
          text: textAtRequest,
          revision: acknowledgement.draftRevision,
        });
      })
      .catch(() => {
        if (projectionRef.current === currentProjection)
          setErrorMessage('Your latest transcript changes are not saved yet.');
      })
      .finally(() => {
        checkpointInFlightRef.current = null;
        const shouldContinue = checkpointQueuedRef.current;
        checkpointQueuedRef.current = false;
        if (shouldContinue) setTimeout(() => void flushCheckpoint(), 0);
      });
    checkpointInFlightRef.current = request;
    return request;
  }, [dispatchTranscript, runner]);

  useEffect(() => {
    if (!resultOnly || invalidRouteLink) return;
    let active = true;
    const generation = ++retainedResultGenerationRef.current;
    retainedScoringGenerationRef.current = null;
    setErrorMessage(null);
    setRetainedResult(null);
    setScoringInProgress(false);
    setScoringFailureMessage(null);
    void api().result(sessionId).then((next) => {
      if (active) setRetainedResult(next);
    }).catch(() => {
      if (active) setErrorMessage('The saved MMI result is unavailable.');
    });
    return () => {
      active = false;
      if (retainedResultGenerationRef.current === generation) retainedResultGenerationRef.current += 1;
    };
  }, [api, invalidRouteLink, resultOnly, sessionId, restorationRevision]);

  const retryRetainedScoring = useCallback(async () => {
    if (!resultOnly || retainedResult?.sessionId !== sessionId || retainedScoringGenerationRef.current !== null) return;
    const generation = retainedResultGenerationRef.current;
    const isCurrent = () => retainedResultGenerationRef.current === generation;
    retainedScoringGenerationRef.current = generation;
    setScoringInProgress(true);
    setScoringFailureMessage(null);
    const refreshResult = async () => {
      const next = await api().result(sessionId);
      if (isCurrent()) setRetainedResult(next);
      return next;
    };
    try {
      // Saved-result reads are free. Reread before explicit retry so completed,
      // expired and already active responses are never added to the retry queue.
      const latest = await refreshResult();
      if (!isCurrent()) return;
      const promptOrders = retryablePromptOrders(latest.feedback);
      if (promptOrders.length === 0) return;
      const outcomes = await scoreCandidateMmiResponses(
        promptOrders,
        (promptOrder) => {
          if (!isCurrent()) return Promise.reject(new Error('Result screen was closed.'));
          return scoringApi().scoreCandidateResponse(sessionId, promptOrder);
        },
        { onSettled: async () => { if (isCurrent()) await refreshResult(); } },
      );
      if (!isCurrent()) return;
      setScoringFailureMessage(candidateMmiScoringFailureMessage(outcomes));
      await refreshResult();
    } catch {
      if (isCurrent()) setScoringFailureMessage('Your saved feedback could not be updated. Try again.');
    } finally {
      if (retainedScoringGenerationRef.current === generation) retainedScoringGenerationRef.current = null;
      if (isCurrent()) setScoringInProgress(false);
    }
  }, [api, resultOnly, retainedResult, scoringApi, sessionId]);

  useEffect(() => {
    if (resultOnly || invalidRouteLink) return;
    if (!UUID_PATTERN.test(sessionId) || openedSessionRef.current === sessionId) return;
    let active = true;
    setErrorMessage(null);
    openedSessionRef.current = sessionId;
    void runner().restore(sessionId)
      .then((nextProjection) => {
        if (active) acceptProjection(nextProjection);
      })
      .catch(() => {
        if (!active) return;
        openedSessionRef.current = null;
        setErrorMessage('The MMI station is unavailable. Return to practice and try again.');
      });
    return () => { active = false; };
  }, [acceptProjection, invalidRouteLink, resultOnly, runner, sessionId, restorationRevision]);

  useEffect(() => {
    if (projection?.phaseEndsAt === null || projection === null) return;
    const interval = setInterval(() => setTick((value) => value + 1), 250);
    return () => clearInterval(interval);
  }, [projection]);

  const remaining = useMemo(() => {
    void tick;
    return secondsRemaining(anchorRef.current);
  }, [projection, tick]);

  useEffect(() => {
    if (checkpointTimerRef.current) clearTimeout(checkpointTimerRef.current);
    if (projection?.phase !== 'response' || transcript === null || transcript.frozen || !transcript.dirty)
      return;
    checkpointTimerRef.current = setTimeout(
      () => void flushCheckpoint(),
      CHECKPOINT_DEBOUNCE_MS,
    );
    return () => {
      if (checkpointTimerRef.current) clearTimeout(checkpointTimerRef.current);
    };
  }, [flushCheckpoint, projection, transcript]);

  useEffect(() => {
    if (
      projection?.phase !== 'response' ||
      transcript === null ||
      transcript.frozen ||
      !transcript.dirty ||
      remaining <= 0 ||
      remaining > 2
    ) return;
    void flushCheckpoint();
  }, [flushCheckpoint, projection, remaining, transcript]);

  useEffect(() => {
    if (typeof document === 'undefined' || typeof window === 'undefined') return;
    const flushBeforeThrottle = () => void flushCheckpoint();
    const flushWhenHidden = () => {
      if (document.visibilityState === 'hidden') flushBeforeThrottle();
    };
    document.addEventListener('visibilitychange', flushWhenHidden);
    window.addEventListener('pagehide', flushBeforeThrottle);
    return () => {
      document.removeEventListener('visibilitychange', flushWhenHidden);
      window.removeEventListener('pagehide', flushBeforeThrottle);
    };
  }, [flushCheckpoint]);

  const completeCurrentResponse = useCallback(async (submittedTranscript: string, action: 'submit' | 'skip' | 'timer') => {
    const currentProjection = projectionRef.current;
    if (currentProjection?.phase !== 'response') return;
    const key = phaseKey(currentProjection);
    if (expiringPhaseRef.current === key) return;
    const previousCompletion = pendingResponseCompletionRef.current;
    const pending = previousCompletion?.phaseKey === key ? previousCompletion : null;
    const originalAction = pending?.action ?? action;
    const originalTranscript = pending?.transcript ?? submittedTranscript;
    expiringPhaseRef.current = key;
    setAdvanceFailed(false);
    setErrorMessage(null);
    setResponseAction(originalAction);
    const identity = responseIdentity(currentProjection)!;
    if (checkpointTimerRef.current) clearTimeout(checkpointTimerRef.current);
    if (originalAction === 'submit' && secondsRemaining(anchorRef.current) > 0) {
      await speechPort().stopAndFlush({ responseIdentity: identity });
    } else {
      await speechPort().stop({ responseIdentity: identity });
    }
    frozenResponseRef.current = identity;
    dispatchTranscript({ type: 'freeze', responseIdentity: identity });
    const transcriptForCompletion = originalAction === 'submit'
      ? transcriptRef.current?.committedText ?? originalTranscript
      : originalTranscript;
    let finalizationKey: string;
    try {
      finalizationKey = pending?.finalizationKey ?? finalizationKeyForResponse(
        currentProjection.sessionId,
        currentProjection.promptOrder,
        volatileFinalizationKeysRef.current,
      );
    } catch {
      expiringPhaseRef.current = null;
      setResponseAction(null);
      setAdvanceFailed(true);
      setErrorMessage('This browser cannot create a secure response identity.');
      return;
    }
    const pendingCompletion = pending ?? Object.freeze({ phaseKey: key, action: originalAction, transcript: transcriptForCompletion, finalizationKey });
    pendingResponseCompletionRef.current = pendingCompletion;
    const deadlineReached = secondsRemaining(anchorRef.current) === 0;
    const completion = originalAction === 'timer' || deadlineReached
      ? (checkpointInFlightRef.current ?? Promise.resolve())
          .then(() => runner().expireCurrentPhase(finalizationKey))
      : runner().completeCurrentResponse({ transcript: pendingCompletion.transcript, finalizationKey });
    void completion
      .then((nextProjection) => {
        if (pendingResponseCompletionRef.current === pendingCompletion) pendingResponseCompletionRef.current = null;
        acceptProjection(nextProjection);
      })
      .catch(() => {
        if (expiringPhaseRef.current === key) expiringPhaseRef.current = null;
        setAdvanceFailed(true);
        setErrorMessage('The MMI station could not advance safely.');
      })
      .finally(() => setResponseAction(null));
  }, [acceptProjection, dispatchTranscript, runner, speechPort]);

  const advanceExpiredPhase = useCallback(() => {
    const currentProjection = projectionRef.current;
    if (currentProjection === null || currentProjection.phaseEndsAt === null) return;
    if (currentProjection.phase === 'response') {
      completeCurrentResponse(transcriptRef.current?.committedText ?? '', 'timer');
      return;
    }
    const key = phaseKey(currentProjection);
    if (expiringPhaseRef.current === key) return;
    expiringPhaseRef.current = key;
    setAdvanceFailed(false);
    setErrorMessage(null);
    void runner().expireCurrentPhase('')
      .then((nextProjection) => acceptProjection(nextProjection))
      .catch(() => {
        if (expiringPhaseRef.current === key) expiringPhaseRef.current = null;
        setAdvanceFailed(true);
        setErrorMessage('The MMI station could not advance safely.');
      });
  }, [acceptProjection, completeCurrentResponse, runner]);

  useEffect(() => {
    if (projection === null || remaining !== 0 || projection.phaseEndsAt === null) return;
    advanceExpiredPhase();
  }, [advanceExpiredPhase, projection, remaining]);

  const completedSessionId = !invalidRouteLink && !resultOnly && projection?.phase === 'completed' ? projection.sessionId : null;

  const scoreCompletedStation = useCallback(async (completedId: string) => {
    if (completedScoringSessionRef.current === completedId) return;
    completedScoringSessionRef.current = completedId;
    setScoringInProgress(true);
    setScoringFailureMessage(null);
    setFeedbackMessage(null);

    let failureMessage: string | null = null;
    try {
      let existingFeedback: readonly CandidateMmiFeedback[] | null = null;
      try {
        existingFeedback = await api().feedback(completedId);
        setFeedback(existingFeedback);
      } catch {
        // Preserve the existing safe generic failure after the scoring attempt.
      }
      const promptOrders = retryablePromptOrders(existingFeedback);
      if (promptOrders.length === 0) return;
      const outcomes = await scoreCandidateMmiResponses(
        promptOrders,
        (promptOrder) => scoringApi().scoreCandidateResponse(completedId, promptOrder),
        { onSettled: async () => { setFeedback(await api().feedback(completedId)); } },
      );
      failureMessage = candidateMmiScoringFailureMessage(outcomes);
      try {
        setFeedback(await api().feedback(completedId));
      } catch {
        failureMessage ??= 'AI scoring is unavailable. Try again.';
      }
    } finally {
      setScoringFailureMessage(failureMessage);
      setScoringInProgress(false);
    }
  }, [api, scoringApi]);

  useEffect(() => {
    if (!completedSessionId) return;
    void scoreCompletedStation(completedSessionId);
  }, [completedSessionId, scoreCompletedStation]);

  useEffect(() => {
    if (!completedSessionId) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const startedAt = Date.now();
    const poll = async () => {
      try {
        const nextFeedback = await api().feedback(completedSessionId);
        if (!active) return;
        setFeedback(nextFeedback);
        if (feedbackIsTerminal(nextFeedback)) {
          setFeedbackMessage(null);
          return;
        }
      } catch {
        if (!active) return;
      }
      if (Date.now() - startedAt >= FEEDBACK_POLL_LIMIT_MS) {
        setFeedbackMessage('Some feedback is still processing. You can return later to view it.');
        return;
      }
      timer = setTimeout(() => void poll(), FEEDBACK_POLL_MS);
    };
    void poll();
    return () => {
      active = false;
      if (timer) clearTimeout(timer);
    };
  }, [api, completedSessionId]);

  const retryAiScoring = useCallback(() => {
    if (!completedSessionId || scoringInProgress || retryablePromptOrders(feedback).length === 0) return;
    completedScoringSessionRef.current = null;
    void scoreCompletedStation(completedSessionId);
  }, [completedSessionId, feedback, scoreCompletedStation, scoringInProgress]);

  useEffect(() => () => {
    if (checkpointTimerRef.current) clearTimeout(checkpointTimerRef.current);
    void speechPortRef.current?.abort();
  }, []);

  const testMicrophone = async () => {
    setTestingMicrophone(true);
    setErrorMessage(null);
    try {
      await speechPort().preflight({ onStatus: setPreflightStatus });
    } finally {
      setTestingMicrophone(false);
    }
  };

  const cancelMicrophoneTest = () => {
    void speechPort().abort();
    setPreflightStatus('idle');
  };

  const pauseSpeech = async () => {
    const identity = responseIdentity(projectionRef.current);
    if (!identity) return;
    await speechPort().stopAndFlush({ responseIdentity: identity });
    setSpeechStatus('idle');
  };

  const startStation = async () => {
    setStarting(true);
    setErrorMessage(null);
    try {
      const nextProjection = await runner().start(scope);
      openedSessionRef.current = nextProjection.sessionId;
      acceptProjection(nextProjection);
      router.replace({
        pathname: '/practice/mmi-station' as never,
        params: { sessionId: nextProjection.sessionId },
      });
    } catch (error) {
      if (error instanceof CandidateMmiApiError && error.kind === 'subscription_required') {
        setStarting(false);
        router.replace('/plans');
        return;
      }
      setErrorMessage(
        error instanceof CandidateMmiApiError && error.kind === 'active_session_scope_mismatch'
          ? error.message
          : 'The MMI station could not start. Try again.',
      );
      setStarting(false);
    }
  };

  const handleLeave = async () => {
    setLeaving(true);
    setErrorMessage(null);
    await speechPort().abort();
    try {
      await runner().leave();
      router.replace('/(tabs)/practice');
    } catch {
      setErrorMessage('Leaving the MMI station was not completed. Try again.');
      setLeaving(false);
    }
  };

  if (!invalidRouteLink && resultOnly && retainedResult?.sessionId === sessionId) {
    const retryAvailable = retryablePromptOrders(retainedResult.feedback).length > 0;
    return (
      <SafeAreaView style={styles.safe}>
        <ScrollView contentContainerStyle={styles.content}>
          <Text style={styles.eyebrow}>SAVED MMI RESULT</Text>
          <Text style={styles.title}>Station result</Text>
          <Text style={styles.status}>{retainedResult.overallPct === null ? 'Rubric scoring is not complete.' : `Overall station score · ${retainedResult.overallPct}%`}</Text>
          {retainedResult.feedback.map((item) => <FeedbackCard key={item.promptOrder} item={item} scoringInProgress={scoringInProgress} retryAvailable={retryAvailable} />)}
          {scoringInProgress ? <InlineNotice title="AI evaluation in progress" message="Your unscored answers are being evaluated." tone="info" /> : null}
          {scoringFailureMessage ? <InlineNotice title="AI scoring could not complete" message={scoringFailureMessage} tone="error" /> : null}
          {retainedResult.status === 'awaiting_scoring' ? <Button label="Refresh feedback" disabled={scoringInProgress} onPress={() => setRestorationRevision(value => value + 1)} variant="secondary" labelStyle={styles.actionLabel} /> : null}
          {retryAvailable ? <>
            <Text style={styles.status}>Only unscored answers will be retried. Retrying uses your remaining daily AI allowance.</Text>
            <Button label="Retry AI scoring" disabled={scoringInProgress} onPress={() => void retryRetainedScoring()} variant="secondary" labelStyle={styles.actionLabel} />
          </> : null}
          <Button label="Return to progress" onPress={() => router.replace('/(tabs)/progress')} labelStyle={styles.actionLabel} />
        </ScrollView>
      </SafeAreaView>
    );
  }

  if (projection === null && routeSessionId === undefined && !resultOnly && !invalidRouteLink) {
    const supported = speechPort().getCapability().supported;
    return (
      <SafeAreaView style={styles.safe}>
        <ScrollView contentContainerStyle={styles.content}>
          <Text style={styles.eyebrow}>11-MINUTE MMI STATION</Text>
          <Text style={styles.title}>Check your setup</Text>
          <View style={styles.panel}>
            <Text style={styles.label}>Browser speech service</Text>
            <Text style={styles.reading}>
              Your browser or platform may send microphone audio to its speech
              provider for transcription. This app and its database store no raw
              audio. The full finalized transcript text is deleted immediately after successful scoring;
              answer excerpts of up to 300 characters per criterion are retained with your feedback;
              unresolved transcript text is automatically deleted within 24 hours.
              Your browser speech provider may process audio under its own terms.
            </Text>
          </View>
          <Text style={styles.reading}>AI feedback may assess only the opening portion of very long answers.</Text>
          <Text style={styles.status}>
            {supported
              ? preflightStatus === 'listening'
                ? 'Microphone ready. Start the station when you are ready, then choose when to begin speaking.'
                : speechStatusMessage(preflightStatus)
              : speechStatusMessage('unsupported')}
          </Text>
          {errorMessage ? <InlineNotice title="Station unavailable" message={errorMessage} tone="error" /> : null}
          <View style={styles.actions}>
            <Button
              label={testingMicrophone ? 'Testing microphone' : 'Test microphone'}
              onPress={() => void testMicrophone()}
              loading={testingMicrophone}
              disabled={!supported || starting}
              variant="secondary"
              labelStyle={styles.actionLabel}
            />
            {testingMicrophone ? (
              <Button
                label="Cancel microphone test"
                onPress={cancelMicrophoneTest}
                variant="secondary"
                labelStyle={styles.actionLabel}
              />
            ) : null}
            <Button
              label={starting ? 'Starting station' : 'Start station'}
              onPress={() => void startStation()}
              loading={starting}
              disabled={testingMicrophone}
              labelStyle={styles.actionLabel}
            />
          </View>
        </ScrollView>
      </SafeAreaView>
    );
  }

  if (projection === null || invalidRouteLink) {
    const restorationError = invalidRouteLink
      ? 'This station link is incomplete or invalid. Return and open the station again.'
      : errorMessage;
    return (
      <SafeAreaView style={styles.safe}>
        <View style={styles.centered}>
          <Text style={styles.title}>{restorationError ? 'Station unavailable' : resultOnly ? 'Loading saved MMI result' : 'Restoring MMI station'}</Text>
          {restorationError ? <InlineNotice title="Station unavailable" message={restorationError} tone="error" /> : null}
          {restorationError && !invalidRouteLink ? <Button label={resultOnly ? 'Retry loading result' : 'Retry restoring station'} onPress={() => setRestorationRevision(value => value + 1)} variant="secondary" labelStyle={styles.actionLabel} /> : null}
          <Button label={resultOnly ? 'Return to progress' : 'Return to practice'} onPress={() => router.replace(resultOnly ? '/(tabs)/progress' : '/(tabs)/practice')} labelStyle={styles.actionLabel} />
        </View>
      </SafeAreaView>
    );
  }

  if (projection.phase === 'completed' || projection.phase === 'abandoned') {
    return (
      <SafeAreaView style={styles.safe}>
        <ScrollView contentContainerStyle={styles.content}>
          <Text style={styles.eyebrow}>MMI STATION</Text>
          <Text style={styles.title}>
            {projection.phase === 'completed' ? 'Station complete' : 'Station closed'}
          </Text>
          {projection.phase === 'completed' ? (
            <>
              <Text style={styles.status}>Rubric results · five questions in station order</Text>
              {feedback?.map((item) => <FeedbackCard key={item.promptOrder} item={item} scoringInProgress={scoringInProgress} retryAvailable />) ?? (
                <Text style={styles.reading}>Preparing feedback…</Text>
              )}
              {scoringInProgress ? (
                <InlineNotice
                  title="AI evaluation in progress"
                  message="Your completed station is being evaluated."
                  tone="info"
                />
              ) : null}
              {scoringFailureMessage ? (
                <>
                  <InlineNotice
                    title="AI scoring could not complete"
                    message={scoringFailureMessage}
                    tone="error"
                  />
                  {retryablePromptOrders(feedback).length > 0 ? (
                    <Button
                      label="Retry AI scoring"
                      onPress={retryAiScoring}
                      variant="secondary"
                      labelStyle={styles.actionLabel}
                    />
                  ) : null}
                </>
              ) : null}
              {feedbackMessage ? <InlineNotice title="Feedback update" message={feedbackMessage} tone="warning" /> : null}
            </>
          ) : null}
          <Button
            label="Return to practice"
            onPress={() => router.replace('/(tabs)/practice')}
            labelStyle={styles.actionLabel}
          />
        </ScrollView>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <View style={styles.header}>
          <View>
            <Text style={styles.eyebrow}>MMI STATION</Text>
            <Text style={styles.timer} accessibilityLabel={`${remaining} seconds remaining`}>
              {formatSeconds(remaining)}
            </Text>
          </View>
          <TouchableOpacity onPress={() => setLeaveOpen(true)} accessibilityRole="button">
            <Text style={styles.leave}>Leave</Text>
          </TouchableOpacity>
        </View>
        {errorMessage ? <InlineNotice title="Station update" message={errorMessage} tone="error" /> : null}
        {advanceFailed ? (
          <Button
            label="Retry advance"
            onPress={advanceExpiredPhase}
            variant="secondary"
            labelStyle={styles.actionLabel}
          />
        ) : null}
        {projection.phase === 'scenario' ? (
          <View style={styles.panel}>
            <Text style={styles.label}>60-second brief</Text>
            <Text style={styles.reading}>{projection.scenarioText}</Text>
            <Text style={styles.status}>
              Read only. You can start the microphone when you are ready to answer.
            </Text>
          </View>
        ) : projection.phase === 'response' ? (
          <>
            <View style={styles.panel}>
              <Text style={styles.label}>
                Response {projection.promptOrder} · 120-second response
              </Text>
              <Text style={styles.reading}>{projection.promptText}</Text>
            </View>
            <View style={styles.transcriptPanel}>
              <View style={styles.transcriptHeader}>
                <Text style={styles.label}>Your live transcript</Text>
                <Text style={styles.count}>
                  {Array.from(transcript?.committedText ?? '').length} / {CANDIDATE_MMI_TRANSCRIPT_MAX_CODE_POINTS}
                </Text>
              </View>
              <Text style={styles.status}>{speechStatusMessage(speechStatus)}</Text>
              {speechStatus !== 'listening' ? (
                <Button
                  label="Resume microphone"
                  onPress={() => void beginSpeech()}
                  disabled={!speechPort().getCapability().supported || transcript?.frozen}
                  variant="secondary"
                  small
                  labelStyle={styles.actionLabel}
                />
              ) : (
                <Button
                  label="Pause microphone"
                  onPress={() => void pauseSpeech()}
                  disabled={transcript?.frozen}
                  variant="secondary"
                  small
                  labelStyle={styles.actionLabel}
                />
              )}
              <TextInput
                accessibilityLabel="Your response transcript"
                style={styles.transcriptInput}
                multiline
                value={transcript?.committedText ?? ''}
                onChangeText={(value) => {
                  dispatchTranscript({
                    type: 'manualReplace',
                    responseIdentity: responseIdentity(projection)!,
                    text: value,
                  });
                  if (remaining <= 2) void flushCheckpoint();
                }}
                onBlur={() => void flushCheckpoint()}
                editable={transcript?.frozen !== true && remaining > 0 && responseAction === null}
                placeholder="Speak, use your device dictation, or type your response here."
                placeholderTextColor={colors.neutral[500]}
                textAlignVertical="top"
              />
              {transcript?.interimText ? (
                <Text style={styles.interim}>Hearing: {transcript.interimText}</Text>
              ) : null}
              <Text style={styles.savedHint}>
                {transcript?.dirty ? 'Saving transcript changes…' : 'Transcript saved.'}
              </Text>
              <View style={styles.responseActions}>
                <Button
                  label="Submit answer now"
                  onPress={() => completeCurrentResponse(
                    transcriptRef.current?.committedText ?? '',
                    'submit',
                  )}
                  loading={responseAction === 'submit'}
                  disabled={responseAction !== null || transcript?.frozen || remaining <= 0}
                  style={styles.responseAction}
                  labelStyle={styles.actionLabel}
                />
                <Button
                  label="Skip question"
                  onPress={() => completeCurrentResponse('', 'skip')}
                  loading={responseAction === 'skip'}
                  disabled={responseAction !== null || transcript?.frozen || remaining <= 0}
                  style={styles.responseAction}
                  labelStyle={styles.actionLabel}
                  variant="secondary"
                />
              </View>
            </View>
          </>
        ) : null}
        {leaveOpen ? (
          <ConfirmAction
            title="Leave MMI station?"
            message="The current station will close."
            confirmLabel="Leave station"
            busy={leaving}
            onConfirm={handleLeave}
            onCancel={() => setLeaveOpen(false)}
          />
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg.primary },
  centered: { flex: 1, justifyContent: 'center', padding: 24, gap: 20 },
  content: { padding: 24, gap: 20, flexGrow: 1 },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' },
  actions: { gap: 12 },
  responseActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  responseAction: { flexGrow: 1, minWidth: 220 },
  transcriptHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12 },
  eyebrow: {
    fontFamily: corridorTypography.readingMedium,
    fontSize: 15,
    lineHeight: 20,
    letterSpacing: 0.8,
    color: colors.neutral[600],
  },
  title: {
    fontFamily: corridorTypography.readingMedium,
    fontSize: 34,
    lineHeight: 42,
    color: colors.primary[900],
  },
  timer: {
    fontFamily: corridorTypography.readingMedium,
    fontSize: 40,
    lineHeight: 46,
    color: colors.primary[900],
    marginTop: 4,
  },
  leave: {
    fontFamily: corridorTypography.readingMedium,
    fontSize: 17,
    lineHeight: 24,
    color: colors.error,
    paddingVertical: 8,
  },
  panel: { backgroundColor: colors.bg.white, borderWidth: 1, borderColor: colors.bg.tertiary, padding: 20, gap: 12 },
  transcriptPanel: { backgroundColor: colors.bg.white, borderTopWidth: 4, borderColor: colors.teal[400], padding: 20, gap: 12 },
  feedbackCard: { backgroundColor: colors.bg.white, borderLeftWidth: 4, borderColor: colors.teal[400], padding: 20, gap: 10 },
  transcriptInput: {
    minHeight: 180,
    borderWidth: 1,
    borderColor: colors.primary[300],
    backgroundColor: colors.bg.primary,
    padding: 14,
    fontFamily: corridorTypography.reading,
    fontSize: 20,
    lineHeight: 30,
    color: colors.neutral[900],
  },
  label: {
    fontFamily: corridorTypography.readingMedium,
    fontSize: 20,
    lineHeight: 28,
    color: colors.primary[900],
  },
  reading: {
    fontFamily: corridorTypography.reading,
    fontSize: 22,
    lineHeight: 32,
    color: colors.neutral[700],
  },
  status: {
    fontFamily: corridorTypography.reading,
    fontSize: 18,
    lineHeight: 27,
    color: colors.neutral[600],
  },
  count: {
    fontFamily: corridorTypography.reading,
    fontSize: 16,
    lineHeight: 22,
    color: colors.neutral[600],
  },
  interim: {
    fontFamily: corridorTypography.reading,
    fontSize: 18,
    lineHeight: 27,
    color: colors.info,
    fontStyle: 'italic',
  },
  savedHint: {
    fontFamily: corridorTypography.reading,
    fontSize: 16,
    lineHeight: 23,
    color: colors.neutral[600],
  },
  score: {
    fontFamily: corridorTypography.readingMedium,
    fontSize: 24,
    lineHeight: 32,
    color: colors.primary[900],
  },
  feedbackHeading: {
    fontFamily: corridorTypography.readingMedium,
    fontSize: 19,
    lineHeight: 27,
    color: colors.primary[900],
  },
  feedbackText: {
    fontFamily: corridorTypography.reading,
    fontSize: 18,
    lineHeight: 27,
    color: colors.neutral[700],
  },
  actionLabel: {
    fontFamily: corridorTypography.readingMedium,
    fontSize: 18,
    lineHeight: 24,
    letterSpacing: 0.2,
    textTransform: 'none',
  },
});
