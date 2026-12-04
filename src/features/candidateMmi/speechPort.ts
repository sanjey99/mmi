import type {
  CandidateMmiSpeechCallbacks,
  CandidateMmiSpeechCapability,
  CandidateMmiSpeechPort,
  CandidateMmiSpeechRecognitionConstructor,
  CandidateMmiSpeechRecognitionEvent,
  CandidateMmiSpeechRecognitionInstance,
  CandidateMmiSpeechStatus,
} from './types';

type SpeechConstructors = Readonly<{
  SpeechRecognition?: CandidateMmiSpeechRecognitionConstructor;
  webkitSpeechRecognition?: CandidateMmiSpeechRecognitionConstructor;
}>;

type ActiveResponse = Readonly<{
  generation: number;
  responseIdentity: string;
  callbacks: CandidateMmiSpeechCallbacks;
  recognition: CandidateMmiSpeechRecognitionInstance;
  restartable: boolean;
  stopping?: Readonly<{
    resolve: () => void;
    timer: ReturnType<typeof setTimeout>;
    promise: Promise<void>;
  }>;
}>;

type ActivePreflight = Readonly<{
  generation: number;
  recognition: CandidateMmiSpeechRecognitionInstance;
  settle: (status: CandidateMmiSpeechStatus, abort?: boolean) => void;
}>;

type SpeechStartInput = Readonly<{ responseIdentity: string }> & CandidateMmiSpeechCallbacks;

function normalizeText(value: string): string {
  return value.normalize('NFKC').replace(/\s+/gu, ' ').trim();
}

function recognitionErrorStatus(error: string): Readonly<{ status: CandidateMmiSpeechStatus; restartable: boolean }> {
  if (error === 'not-allowed' || error === 'service-not-allowed') return { status: 'permission_denied', restartable: false };
  if (error === 'audio-capture' || error === 'network') return { status: 'unavailable', restartable: false };
  if (error === 'no-speech') return { status: 'restarting', restartable: true };
  return { status: 'unavailable', restartable: false };
}

function decodeResults(event: CandidateMmiSpeechRecognitionEvent): Readonly<{ finals: readonly string[]; interim: string }> {
  const finals: string[] = [];
  const interim: string[] = [];
  for (let index = Math.max(0, event.resultIndex); index < event.results.length; index += 1) {
    const result = event.results[index];
    const text = result?.[0] ? normalizeText(result[0].transcript) : '';
    if (!text) continue;
    if (result.isFinal) finals.push(text); else interim.push(text);
  }
  return Object.freeze({ finals, interim: normalizeText(interim.join(' ')) });
}

function stopRecognition(recognition: CandidateMmiSpeechRecognitionInstance, abort: boolean): void {
  if (abort && recognition.abort) recognition.abort(); else recognition.stop();
}

function cleanupRecognition(recognition: CandidateMmiSpeechRecognitionInstance, abort: boolean): void {
  try { stopRecognition(recognition, abort); } catch { /* Native cleanup cannot reopen a settled lifecycle. */ }
}

export function createBrowserSpeechPort(constructors: SpeechConstructors): CandidateMmiSpeechPort {
  const selectedRecognition = constructors.SpeechRecognition
    ? { constructor: constructors.SpeechRecognition, implementation: 'speech_recognition' as const }
    : constructors.webkitSpeechRecognition
      ? { constructor: constructors.webkitSpeechRecognition, implementation: 'webkit_speech_recognition' as const }
      : null;
  const Recognition = selectedRecognition?.constructor;
  const capability: CandidateMmiSpeechCapability = Object.freeze(selectedRecognition
    ? { supported: true, implementation: selectedRecognition.implementation }
    : { supported: false, implementation: 'none' });
  let generation = 0;
  let activeResponse: ActiveResponse | null = null;
  let preflight: ActivePreflight | null = null;

  function isCurrent(active: ActiveResponse): boolean {
    return activeResponse?.generation === active.generation && activeResponse.responseIdentity === active.responseIdentity;
  }

  function finishResponse(active: ActiveResponse, abort: boolean, cleanUp: boolean): void {
    if (!isCurrent(active)) return;
    const current = activeResponse;
    if (!current) return;
    generation += 1;
    activeResponse = null;
    if (current.stopping) {
      clearTimeout(current.stopping.timer);
      current.stopping.resolve();
    }
    if (cleanUp) cleanupRecognition(current.recognition, abort);
  }

  function createRecognition(): CandidateMmiSpeechRecognitionInstance | null {
    if (!Recognition) return null;
    const recognition = new Recognition();
    recognition.lang = 'en-GB';
    recognition.continuous = true;
    recognition.interimResults = true;
    return recognition;
  }

  function launch(input: SpeechStartInput): void {
    const recognition = createRecognition();
    if (!recognition) {
      input.onStatus('unsupported');
      return;
    }
    const current: ActiveResponse = { generation: ++generation, responseIdentity: input.responseIdentity, callbacks: input, recognition, restartable: true };
    activeResponse = current;
    let started = false;
    recognition.onstart = () => {
      if (!isCurrent(current) || activeResponse?.stopping || started) return;
      started = true;
      input.onStatus('listening');
    };
    recognition.onresult = event => {
      if (!isCurrent(current)) return;
      const decoded = decodeResults(event);
      decoded.finals.forEach(input.onFinalFragment);
      input.onInterimText(decoded.interim);
    };
    recognition.onerror = event => {
      if (!isCurrent(current)) return;
      if (activeResponse?.stopping) {
        finishResponse(activeResponse, false, false);
        return;
      }
      const mapped = recognitionErrorStatus(event.error);
      activeResponse = Object.freeze({ ...current, restartable: mapped.restartable });
      input.onStatus(mapped.status);
    };
    recognition.onend = () => {
      if (!isCurrent(current)) return;
      if (activeResponse?.stopping) {
        finishResponse(activeResponse, false, false);
        return;
      }
      if (activeResponse?.restartable !== true) return;
      input.onStatus('restarting');
      launch(input);
    };
    try {
      recognition.start();
    } catch {
      if (isCurrent(current)) {
        activeResponse = null;
        generation += 1;
        input.onStatus('unavailable');
      }
    }
  }

  return Object.freeze({
    getCapability: (): CandidateMmiSpeechCapability => capability,
    start: async (input: SpeechStartInput) => {
      if (activeResponse) {
        finishResponse(activeResponse, true, true);
      }
      launch(input);
    },
    stop: async (input: Readonly<{ responseIdentity: string }>) => {
      if (!activeResponse || activeResponse.responseIdentity !== input.responseIdentity) return;
      finishResponse(activeResponse, false, true);
    },
    stopAndFlush: async ({ responseIdentity, timeoutMs = 500 }: Readonly<{ responseIdentity: string; timeoutMs?: number }>) => {
      if (!activeResponse || activeResponse.responseIdentity !== responseIdentity) return;
      if (activeResponse.stopping) return activeResponse.stopping.promise;
      const active = activeResponse;
      let resolveStop!: () => void;
      const promise = new Promise<void>(resolve => { resolveStop = resolve; });
      const timer = setTimeout(() => finishResponse(active, true, true), Math.max(1, timeoutMs));
      activeResponse = Object.freeze({
        ...active,
        restartable: false,
        stopping: Object.freeze({ resolve: resolveStop, timer, promise }),
      });
      try {
        active.recognition.stop();
      } catch {
        finishResponse(activeResponse, true, true);
      }
      return promise;
    },
    preflight: async ({ onStatus }: Readonly<{ onStatus: (status: CandidateMmiSpeechStatus) => void }>) => {
      if (!Recognition) {
        onStatus('unsupported');
        return 'unsupported';
      }
      preflight?.settle('idle', true);
      const recognition = createRecognition()!;
      return new Promise<CandidateMmiSpeechStatus>(resolve => {
        const current: ActivePreflight = {
          generation: ++generation,
          recognition,
          settle: (status, abort = false) => {
          if (preflight?.generation !== current.generation) return;
          generation += 1;
          preflight = null;
          cleanupRecognition(recognition, abort);
          try { onStatus(status); } catch { /* Consumer callback errors must not leave preflight pending. */ }
          resolve(status);
          },
        };
        preflight = current;
        recognition.onstart = () => current.settle('listening');
        recognition.onend = () => current.settle('unavailable');
        recognition.onerror = event => current.settle(recognitionErrorStatus(event.error).status);
        try { recognition.start(); } catch { current.settle('unavailable'); }
      });
    },
    abort: async () => {
      const response = activeResponse;
      const pendingPreflight = preflight;
      pendingPreflight?.settle('idle', true);
      if (response) finishResponse(response, true, true);
    },
  });
}
