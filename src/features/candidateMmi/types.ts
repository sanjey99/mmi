export type CandidateMmiPromptOrder = 1 | 2 | 3 | 4 | 5;

export type CandidateMmiPracticeScope = 'target' | 'all' | `category:${string}`;

export function isMmiPracticeCategory(value: unknown): value is string {
  return typeof value === 'string'
    && value === value.trim()
    && value === value.toLowerCase()
    && Array.from(value).length >= 1
    && Array.from(value).length <= 100
    && !/[\u0000-\u001f\u007f-\u009f]/.test(value);
}

export function isPracticeScope(value: unknown): value is CandidateMmiPracticeScope {
  return value === 'target' || value === 'all'
    || (typeof value === 'string' && value.startsWith('category:') && isMmiPracticeCategory(value.slice(9)));
}

export type CandidateMmiPhaseProjection = Readonly<{
  kind: 'scenario' | 'response' | 'completed';
  promptOrder: CandidateMmiPromptOrder | null;
  phaseStartedAt: Date;
  phaseEndsAt: Date | null;
}>;

export type CandidateMmiSpeechStatus =
  | 'idle'
  | 'listening'
  | 'restarting'
  | 'unsupported'
  | 'permission_denied'
  | 'unavailable';

export type CandidateMmiSpeechCapability = Readonly<{
  supported: boolean;
  implementation: 'speech_recognition' | 'webkit_speech_recognition' | 'none';
}>;

export type CandidateMmiSpeechCallbacks = Readonly<{
  onFinalFragment: (text: string) => void;
  onInterimText: (text: string) => void;
  onStatus: (status: CandidateMmiSpeechStatus) => void;
}>;

export interface CandidateMmiSpeechRecognitionResult {
  readonly isFinal: boolean;
  readonly 0: Readonly<{ transcript: string }>;
}

export interface CandidateMmiSpeechRecognitionEvent {
  readonly resultIndex: number;
  readonly results: ArrayLike<CandidateMmiSpeechRecognitionResult>;
}

export interface CandidateMmiSpeechRecognitionInstance {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onerror: ((event: Readonly<{ error: string }>) => void) | null;
  onresult: ((event: CandidateMmiSpeechRecognitionEvent) => void) | null;
  start(): void;
  stop(): void;
  abort?(): void;
}

export type CandidateMmiSpeechRecognitionConstructor = new () => CandidateMmiSpeechRecognitionInstance;

export interface CandidateMmiSpeechPort {
  getCapability(): CandidateMmiSpeechCapability;
  start(input: Readonly<{ responseIdentity: string }> & CandidateMmiSpeechCallbacks): Promise<void>;
  stop(input: Readonly<{ responseIdentity: string }>): Promise<void>;
  stopAndFlush(input: Readonly<{ responseIdentity: string; timeoutMs?: number }>): Promise<void>;
  preflight(input: Readonly<{ onStatus: (status: CandidateMmiSpeechStatus) => void }>): Promise<CandidateMmiSpeechStatus>;
  abort(): Promise<void>;
}
