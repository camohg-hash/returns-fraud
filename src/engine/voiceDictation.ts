import { NOTE_CONTENT_MAX_LEN } from './models.ts';

export type VoiceDictationMode = 'live_speech' | 'audio_recording';

export interface SpeechRecognitionAlternativeLike {
  transcript: string;
  confidence: number;
}

export interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

export interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}

export interface SpeechRecognitionErrorEventLike {
  error: string;
  message?: string;
}

export interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  maxAlternatives: number;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

export type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

export const ALLOWED_TRANSCRIPTION_AUDIO_MIMES = new Set<string>([
  'audio/webm',
  'audio/mp4',
  'audio/mpeg',
  'audio/mp3',
  'audio/wav',
  'audio/x-wav',
  'audio/ogg',
  'audio/aac',
]);

// ~6 MB raw audio ceiling (~8 MB base64)
export const MAX_TRANSCRIPTION_AUDIO_BASE64_LEN = 8 * 1024 * 1024;
export const MAX_VOICE_RECORDING_SECONDS = 120;

export function getSpeechRecognitionConstructor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

export function isBrowserSpeechRecognitionSupported(): boolean {
  return getSpeechRecognitionConstructor() !== null;
}

export function isMediaRecorderSupported(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  return (
    typeof MediaRecorder !== 'undefined' &&
    Boolean(navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function')
  );
}

export function pickSupportedAudioMimeType(): string {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return 'audio/webm';
  }
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
  ];
  for (const candidate of candidates) {
    if (MediaRecorder.isTypeSupported(candidate)) {
      return candidate;
    }
  }
  return 'audio/webm';
}

export function normalizeAudioMimeType(rawMime: string): string {
  return rawMime.split(';')[0].trim().toLowerCase();
}

export function validateAudioTranscriptionPayload(input: {
  audioBase64?: unknown;
  mimeType?: unknown;
}):
  | { ok: true; audioBase64: string; mimeType: string }
  | { ok: false; error: string } {
  const rawMime = typeof input.mimeType === 'string' ? input.mimeType : '';
  const cleanMime = normalizeAudioMimeType(rawMime);
  if (!cleanMime || !ALLOWED_TRANSCRIPTION_AUDIO_MIMES.has(cleanMime)) {
    return {
      ok: false,
      error: 'Unsupported audio format. Allowed formats: WebM, MP4, MP3, WAV, OGG, or AAC.',
    };
  }

  const rawData = typeof input.audioBase64 === 'string' ? input.audioBase64.trim() : '';
  const stripped = rawData.includes(',') ? rawData.slice(rawData.indexOf(',') + 1).trim() : rawData;
  if (!stripped || stripped.length < 32) {
    return {
      ok: false,
      error: 'Audio recording is too short or empty. Please speak clearly and try again.',
    };
  }
  if (stripped.length > MAX_TRANSCRIPTION_AUDIO_BASE64_LEN) {
    return {
      ok: false,
      error: 'Audio recording exceeds the 6 MB upload limit. Please record a shorter note.',
    };
  }
  if (!/^[A-Za-z0-9+/=]+$/.test(stripped)) {
    return {
      ok: false,
      error: 'Malformed base64 audio payload.',
    };
  }

  return { ok: true, audioBase64: stripped, mimeType: cleanMime };
}

/**
 * Converts common spoken punctuation phrases into clean punctuation while preserving
 * regular investigation vocabulary.
 */
export function normalizeSpokenPunctuation(rawText: string): string {
  let text = rawText.replace(/\s+/g, ' ').trim();
  if (!text) return '';

  text = text
    .replace(/\bnew paragraph\b/gi, '\n\n')
    .replace(/\bnew line\b/gi, '\n')
    .replace(/\s*\bquestion mark\b/gi, '?')
    .replace(/\s*\bexclamation point\b/gi, '!')
    .replace(/\s*\bexclamation mark\b/gi, '!')
    .replace(/\s*\bsemicolon\b/gi, ';')
    .replace(/\s*\bcolon\b/gi, ':')
    .replace(/\s*\bcomma\b/gi, ',')
    .replace(/\s*\bfull stop\b/gi, '.')
    .replace(/\s*\bperiod\b(?=\s|$)/gi, '.');

  // Tidy spacing around punctuation and line breaks
  text = text
    .replace(/ +([.,!?;:])/g, '$1')
    .replace(/([.,!?;:])(?=[A-Za-z0-9])/g, '$1 ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return text;
}

/**
 * Cleanly appends a dictated transcript segment onto an existing analyst note draft,
 * enforcing spacing, sentence capitalization, and NOTE_CONTENT_MAX_LEN clamping.
 */
export function mergeDictationTranscript(
  existingDraft: string,
  spokenSegment: string,
  maxLen: number = NOTE_CONTENT_MAX_LEN
): { merged: string; truncated: boolean } {
  const normalizedSpoken = normalizeSpokenPunctuation(spokenSegment);
  if (!normalizedSpoken) {
    return { merged: existingDraft.slice(0, maxLen), truncated: existingDraft.length > maxLen };
  }

  const trimmedExisting = existingDraft.replace(/[ \t]+$/g, '');
  const startsFreshSentence =
    trimmedExisting.length === 0 || /[.!?\n]$/.test(trimmedExisting);

  const formattedSpoken = startsFreshSentence
    ? normalizedSpoken.charAt(0).toUpperCase() + normalizedSpoken.slice(1)
    : normalizedSpoken;

  let combined: string;
  if (!trimmedExisting) {
    combined = formattedSpoken;
  } else if (trimmedExisting.endsWith('\n') || formattedSpoken.startsWith('\n')) {
    combined = `${trimmedExisting}${formattedSpoken}`;
  } else if (/^[.,!?;:]/.test(formattedSpoken)) {
    combined = `${trimmedExisting}${formattedSpoken}`;
  } else {
    combined = `${trimmedExisting} ${formattedSpoken}`;
  }

  if (combined.length > maxLen) {
    return { merged: combined.slice(0, maxLen), truncated: true };
  }
  return { merged: combined, truncated: false };
}

export function formatRecordingDuration(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function mapSpeechErrorToMessage(errorCode: string): string {
  switch (errorCode) {
    case 'not-allowed':
    case 'permission-denied':
      return 'Microphone access was blocked. Allow microphone permission in your browser settings and try again.';
    case 'audio-capture':
      return 'No microphone was detected. Connect or enable an input microphone and retry.';
    case 'no-speech':
      return 'No speech detected. Check your microphone level and speak closer to the mic.';
    case 'network':
      return 'Browser speech service could not be reached. Switching to audio capture transcription.';
    case 'service-not-allowed':
      return 'Browser live speech service is restricted in this context. Switching to audio capture transcription.';
    case 'aborted':
      return 'Voice dictation was stopped.';
    default:
      return `Voice dictation encountered an error (${errorCode}). You can continue typing or retry.`;
  }
}

export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const base64 = result.includes(',') ? result.slice(result.indexOf(',') + 1) : result;
      resolve(base64);
    };
    reader.onerror = () => reject(new Error('Failed to read recorded audio data.'));
    reader.readAsDataURL(blob);
  });
}
