import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  Loader2,
  Mic,
  MicOff,
  Send,
  Square,
  Tag,
  X,
} from 'lucide-react';
import {
  Decision,
  NOTE_CONTENT_MAX_LEN,
  ReturnNoteCategory,
  ReturnRequest,
} from '../engine/models';
import {
  NOTE_CATEGORY_LABELS,
  analyzeNoteCategorySuggestions,
} from '../engine/noteCategorySuggestions';
import {
  MAX_VOICE_RECORDING_SECONDS,
  SpeechRecognitionLike,
  VoiceDictationMode,
  blobToBase64,
  formatRecordingDuration,
  getSpeechRecognitionConstructor,
  isBrowserSpeechRecognitionSupported,
  isMediaRecorderSupported,
  mapSpeechErrorToMessage,
  mergeDictationTranscript,
  pickSupportedAudioMimeType,
} from '../engine/voiceDictation';
import { useToast } from '../toast';

interface AddNoteDialogProps {
  open: boolean;
  request: ReturnRequest;
  decision: Decision;
  noteDraft: string;
  onChangeDraft: (next: string) => void;
  noteCategory: ReturnNoteCategory;
  onChangeCategory: (next: ReturnNoteCategory) => void;
  applyOverrideWithNote: boolean;
  onChangeApplyOverride: (next: boolean) => void;
  canOverrideDecisions: boolean;
  savingNote: boolean;
  noteError: string | null;
  onClearError: () => void;
  authToken?: string | null;
  onSubmit: () => void;
  onClose: () => void;
}

const NOTE_CATEGORIES: ReadonlyArray<{ id: ReturnNoteCategory; label: string }> = [
  { id: 'general', label: NOTE_CATEGORY_LABELS.general },
  { id: 'override_approve', label: NOTE_CATEGORY_LABELS.override_approve },
  { id: 'override_deny', label: NOTE_CATEGORY_LABELS.override_deny },
  { id: 'escalation', label: NOTE_CATEGORY_LABELS.escalation },
];

export function AddNoteDialog({
  open,
  request,
  decision,
  noteDraft,
  onChangeDraft,
  noteCategory,
  onChangeCategory,
  applyOverrideWithNote,
  onChangeApplyOverride,
  canOverrideDecisions,
  savingNote,
  noteError,
  onClearError,
  authToken,
  onSubmit,
  onClose,
}: AddNoteDialogProps) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const draftRef = useRef(noteDraft);
  draftRef.current = noteDraft;

  const liveSupported = isBrowserSpeechRecognitionSupported();
  const audioSupported = isMediaRecorderSupported();
  const anyVoiceSupported = liveSupported || audioSupported;

  const [voiceMode, setVoiceMode] = useState<VoiceDictationMode>(() =>
    liveSupported ? 'live_speech' : 'audio_recording'
  );
  const [isListening, setIsListening] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [interimTranscript, setInterimTranscript] = useState('');
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [voiceNotice, setVoiceNotice] = useState<{
    tone: 'error' | 'info';
    text: string;
  } | null>(null);
  useToast(voiceNotice?.text, voiceNotice?.tone === 'error' ? 'error' : 'info');
  const [dismissedCategory, setDismissedCategory] = useState<ReturnNoteCategory | null>(null);

  const combinedNoteText = useMemo(
    () => (interimTranscript ? `${noteDraft} ${interimTranscript}`.trim() : noteDraft),
    [noteDraft, interimTranscript]
  );

  const categoryAnalysis = useMemo(
    () => analyzeNoteCategorySuggestions(combinedNoteText),
    [combinedNoteText]
  );

  const topSuggestion = categoryAnalysis.topSuggestion;
  const secondarySuggestions = useMemo(
    () =>
      categoryAnalysis.suggestions
        .slice(1)
        .filter((s) => s.category !== noteCategory),
    [categoryAnalysis.suggestions, noteCategory]
  );

  const handleSelectCategory = useCallback(
    (nextCategory: ReturnNoteCategory) => {
      onChangeCategory(nextCategory);
      if (nextCategory !== 'override_approve' && nextCategory !== 'override_deny') {
        onChangeApplyOverride(false);
      }
    },
    [onChangeCategory, onChangeApplyOverride]
  );

  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);
  const userStoppedRef = useRef(false);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const releaseMediaStream = useCallback(() => {
    if (mediaStreamRef.current) {
      for (const track of mediaStreamRef.current.getTracks()) {
        track.stop();
      }
      mediaStreamRef.current = null;
    }
  }, []);

  const abortAllVoice = useCallback(() => {
    userStoppedRef.current = true;
    clearTimer();
    if (recognitionRef.current) {
      try {
        recognitionRef.current.onresult = null;
        recognitionRef.current.onerror = null;
        recognitionRef.current.onend = null;
        recognitionRef.current.abort();
      } catch {
        // Ignore browser speech cleanup exceptions
      }
      recognitionRef.current = null;
    }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      try {
        mediaRecorderRef.current.ondataavailable = null;
        mediaRecorderRef.current.onstop = null;
        mediaRecorderRef.current.stop();
      } catch {
        // Ignore recorder cleanup exceptions
      }
    }
    mediaRecorderRef.current = null;
    audioChunksRef.current = [];
    releaseMediaStream();
    setIsListening(false);
    setInterimTranscript('');
    setRecordingSeconds(0);
  }, [clearTimer, releaseMediaStream]);

  // Clean up mic / speech session when dialog closes or unmounts
  useEffect(() => {
    if (!open) {
      abortAllVoice();
      setVoiceNotice(null);
      setIsTranscribing(false);
      setDismissedCategory(null);
      return;
    }
    const focusTimer = window.setTimeout(() => {
      textareaRef.current?.focus();
    }, 40);
    return () => {
      window.clearTimeout(focusTimer);
    };
  }, [open, abortAllVoice]);

  useEffect(() => {
    if (combinedNoteText.trim().length === 0) {
      setDismissedCategory(null);
    }
  }, [combinedNoteText]);

  useEffect(() => {
    return () => {
      abortAllVoice();
    };
  }, [abortAllVoice]);

  // Escape closes the dialog (stopping active dictation cleanly)
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        abortAllVoice();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, abortAllVoice, onClose]);

  const appendSpokenSegment = useCallback(
    (segment: string) => {
      const { merged, truncated } = mergeDictationTranscript(
        draftRef.current,
        segment,
        NOTE_CONTENT_MAX_LEN
      );
      draftRef.current = merged;
      onChangeDraft(merged);
      if (noteError) onClearError();
      if (truncated) {
        setVoiceNotice({
          tone: 'info',
          text: `Note reached the ${NOTE_CONTENT_MAX_LEN}-character limit.`,
        });
      }
    },
    [onChangeDraft, noteError, onClearError]
  );

  const startRecordingTimer = useCallback(
    (onMaxDuration: () => void) => {
      clearTimer();
      setRecordingSeconds(0);
      timerRef.current = window.setInterval(() => {
        setRecordingSeconds((prev) => {
          const next = prev + 1;
          if (next >= MAX_VOICE_RECORDING_SECONDS) {
            onMaxDuration();
          }
          return next;
        });
      }, 1000);
    },
    [clearTimer]
  );

  const startAudioRecording = useCallback(async () => {
    if (!audioSupported) {
      setVoiceNotice({
        tone: 'error',
        text: 'Audio recording is not supported in this browser.',
      });
      return;
    }

    setVoiceNotice(null);
    setInterimTranscript('');
    userStoppedRef.current = false;

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;
      const mimeType = pickSupportedAudioMimeType();
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      mediaRecorderRef.current = recorder;
      audioChunksRef.current = [];

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          audioChunksRef.current.push(ev.data);
        }
      };

      recorder.onstop = () => {
        clearTimer();
        setIsListening(false);
        const chunks = [...audioChunksRef.current];
        audioChunksRef.current = [];
        releaseMediaStream();
        mediaRecorderRef.current = null;

        if (chunks.length === 0) {
          setVoiceNotice({
            tone: 'info',
            text: 'No audio captured. Click Dictate and speak into your microphone.',
          });
          return;
        }

        const recordedMime = recorder.mimeType || mimeType || 'audio/webm';
        const blob = new Blob(chunks, { type: recordedMime });

        setIsTranscribing(true);
        setVoiceNotice({ tone: 'info', text: 'Transcribing recorded note...' });

        void (async () => {
          try {
            const audioBase64 = await blobToBase64(blob);
            const headers: Record<string, string> = {
              'Content-Type': 'application/json',
              'X-Requested-With': 'ReturnsFraudConsole',
            };
            if (authToken) {
              headers.Authorization = `Bearer ${authToken}`;
            }

            const res = await fetch('/api/notes/transcribe', {
              method: 'POST',
              headers,
              body: JSON.stringify({
                audioBase64,
                mimeType: recordedMime,
              }),
            });
            const data = (await res.json().catch(() => ({}))) as {
              ok?: boolean;
              transcript?: string;
              error?: string;
            };

            if (!res.ok || !data.ok || !data.transcript) {
              setVoiceNotice({
                tone: 'error',
                text: data.error ?? 'Could not transcribe audio. Please retry or type manually.',
              });
              return;
            }

            appendSpokenSegment(data.transcript);
            setVoiceNotice({
              tone: 'info',
              text: 'Voice recording transcribed and added to note.',
            });
            textareaRef.current?.focus();
          } catch (err) {
            setVoiceNotice({
              tone: 'error',
              text:
                err instanceof Error
                  ? err.message
                  : 'Network error while transcribing voice note.',
            });
          } finally {
            setIsTranscribing(false);
          }
        })();
      };

      recorder.start(250);
      setIsListening(true);
      startRecordingTimer(() => {
        if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
          mediaRecorderRef.current.stop();
        }
      });
    } catch (err) {
      releaseMediaStream();
      setIsListening(false);
      const name = err instanceof DOMException ? err.name : '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        setVoiceNotice({
          tone: 'error',
          text: mapSpeechErrorToMessage('not-allowed'),
        });
      } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        setVoiceNotice({
          tone: 'error',
          text: mapSpeechErrorToMessage('audio-capture'),
        });
      } else {
        setVoiceNotice({
          tone: 'error',
          text: 'Could not access microphone. Check browser permissions and try again.',
        });
      }
    }
  }, [
    audioSupported,
    authToken,
    appendSpokenSegment,
    clearTimer,
    releaseMediaStream,
    startRecordingTimer,
  ]);

  const startLiveSpeechRecognition = useCallback(() => {
    const Ctor = getSpeechRecognitionConstructor();
    if (!Ctor) {
      if (audioSupported) {
        setVoiceMode('audio_recording');
        void startAudioRecording();
      } else {
        setVoiceNotice({
          tone: 'error',
          text: 'Speech recognition is not supported in this browser.',
        });
      }
      return;
    }

    setVoiceNotice(null);
    setInterimTranscript('');
    userStoppedRef.current = false;

    try {
      const recognition = new Ctor();
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.lang = navigator.language || 'en-US';
      recognition.maxAlternatives = 1;

      recognition.onstart = () => {
        setIsListening(true);
        startRecordingTimer(() => {
          userStoppedRef.current = true;
          try {
            recognition.stop();
          } catch {
            // Ignore stop errors
          }
        });
      };

      recognition.onresult = (event) => {
        let interim = '';
        let finalChunk = '';
        for (let i = event.resultIndex; i < event.results.length; i += 1) {
          const result = event.results[i];
          const text = result[0]?.transcript ?? '';
          if (result.isFinal) {
            finalChunk += `${text} `;
          } else {
            interim += text;
          }
        }
        if (finalChunk.trim()) {
          appendSpokenSegment(finalChunk);
        }
        setInterimTranscript(interim.trim());
      };

      recognition.onerror = (event) => {
        const code = event.error || 'unknown';
        if (code === 'aborted' && userStoppedRef.current) {
          return;
        }
        // Automatically fall back to Audio Capture + Gemini Transcription if browser live speech service is unavailable
        if ((code === 'network' || code === 'service-not-allowed') && audioSupported) {
          clearTimer();
          recognitionRef.current = null;
          setIsListening(false);
          setInterimTranscript('');
          setVoiceMode('audio_recording');
          setVoiceNotice({
            tone: 'info',
            text: mapSpeechErrorToMessage(code),
          });
          void startAudioRecording();
          return;
        }
        setVoiceNotice({
          tone: code === 'no-speech' ? 'info' : 'error',
          text: mapSpeechErrorToMessage(code),
        });
      };

      recognition.onend = () => {
        clearTimer();
        recognitionRef.current = null;
        setIsListening(false);
        setInterimTranscript('');
      };

      recognitionRef.current = recognition;
      recognition.start();
    } catch {
      recognitionRef.current = null;
      setIsListening(false);
      setVoiceNotice({
        tone: 'error',
        text: 'Unable to start live speech dictation. Please check microphone permissions.',
      });
    }
  }, [audioSupported, appendSpokenSegment, clearTimer, startAudioRecording, startRecordingTimer]);

  const handleToggleDictation = () => {
    if (isTranscribing) return;
    if (isListening) {
      userStoppedRef.current = true;
      if (recognitionRef.current) {
        try {
          recognitionRef.current.stop();
        } catch {
          abortAllVoice();
        }
        return;
      }
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        try {
          mediaRecorderRef.current.stop();
        } catch {
          abortAllVoice();
        }
        return;
      }
      abortAllVoice();
      return;
    }

    if (voiceMode === 'live_speech' && liveSupported) {
      startLiveSpeechRecognition();
    } else {
      void startAudioRecording();
    }
  };

  const handleClose = () => {
    abortAllVoice();
    onClose();
  };

  const handleFormSubmit = () => {
    if (isListening) {
      abortAllVoice();
    }
    onSubmit();
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-xs p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) handleClose();
      }}
      role="presentation"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="add-note-dialog-title"
        className="w-full max-w-xl bg-neutral-950 border border-neutral-800 rounded-lg shadow-2xl overflow-hidden"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-4 px-5 py-4 border-b border-neutral-800">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 id="add-note-dialog-title" className="text-sm font-semibold text-white">
                Add Investigation Note
              </h2>
              <span className="font-mono text-xs text-neutral-300 px-1.5 py-0.5 bg-neutral-900 border border-neutral-800 rounded-sm">
                {request.request_id}
              </span>
              <span className="font-mono text-xs tabular-nums text-neutral-400">
                Risk {decision.risk_score.toFixed(1)}
              </span>
            </div>
            <p className="mt-1 text-xs text-neutral-400 truncate">
              {request.customer.customer_id} · {request.customer.email}
            </p>
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Close Add Note dialog"
            className="p-1 text-neutral-400 hover:text-white rounded-md hover:bg-neutral-900 transition-colors cursor-pointer shrink-0"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        {/* Form Body */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            handleFormSubmit();
          }}
          className="p-5 space-y-4"
        >
          {/* Category Picker + Live Keyword Suggestions */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="block text-[11px] font-medium text-neutral-400 uppercase tracking-wider">
                Note Category
              </span>
              {topSuggestion &&
                topSuggestion.category !== noteCategory &&
                dismissedCategory !== topSuggestion.category && (
                  <span className="font-mono text-[10px] uppercase tracking-wider text-neutral-400">
                    Keyword suggestion available
                  </span>
                )}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {NOTE_CATEGORIES.map((cat) => {
                const isSelected = noteCategory === cat.id;
                const isSuggested =
                  !isSelected &&
                  topSuggestion?.category === cat.id &&
                  dismissedCategory !== cat.id;
                return (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => handleSelectCategory(cat.id)}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap cursor-pointer ${
                      isSelected
                        ? 'bg-white text-black border-white'
                        : isSuggested
                          ? 'bg-neutral-900 text-white border-neutral-500 hover:border-neutral-300'
                          : 'bg-black text-neutral-400 border-neutral-800 hover:text-white hover:border-neutral-700'
                    }`}
                  >
                    <span>{cat.label}</span>
                    {isSuggested && (
                      <span className="font-mono text-[10px] text-neutral-300 border-l border-neutral-700 pl-1.5">
                        Suggested
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            {topSuggestion && dismissedCategory !== topSuggestion.category && (
              <div
                role="status"
                aria-live="polite"
                className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-black border border-neutral-800 rounded-md text-xs"
              >
                <div className="flex items-start gap-2 min-w-0 flex-1">
                  {topSuggestion.category === noteCategory ? (
                    <Check
                      size={13}
                      className="mt-0.5 text-emerald-400 shrink-0"
                      aria-hidden="true"
                    />
                  ) : (
                    <Tag
                      size={13}
                      className="mt-0.5 text-neutral-400 shrink-0"
                      aria-hidden="true"
                    />
                  )}
                  <div className="min-w-0">
                    {topSuggestion.category === noteCategory ? (
                      <p className="text-neutral-300 leading-snug">
                        <span className="font-medium text-white">{topSuggestion.label}</span>{' '}
                        matches your note
                        <span className="text-neutral-500"> · {topSuggestion.reason}</span>
                      </p>
                    ) : (
                      <p className="text-neutral-300 leading-snug">
                        Suggested:{' '}
                        <span className="font-semibold text-white">{topSuggestion.label}</span>
                        <span className="ml-1.5 font-mono text-[10px] uppercase tracking-wider text-neutral-400">
                          {topSuggestion.confidence === 'high' ? 'High match' : 'Match'}
                        </span>
                        <span className="block sm:inline sm:ml-1.5 text-[11px] text-neutral-500">
                          {topSuggestion.reason}
                        </span>
                      </p>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                  {topSuggestion.category !== noteCategory && (
                    <button
                      type="button"
                      onClick={() => handleSelectCategory(topSuggestion.category)}
                      className="px-2.5 py-1 text-[11px] font-semibold text-black bg-white rounded-sm hover:bg-neutral-200 transition-colors whitespace-nowrap cursor-pointer"
                    >
                      Apply {topSuggestion.label}
                    </button>
                  )}

                  {secondarySuggestions.slice(0, 1).map((alt) => (
                    <button
                      key={alt.category}
                      type="button"
                      onClick={() => handleSelectCategory(alt.category)}
                      title={alt.reason}
                      className="px-2 py-1 text-[11px] font-medium text-neutral-300 bg-neutral-900 border border-neutral-800 rounded-sm hover:text-white hover:border-neutral-700 transition-colors whitespace-nowrap cursor-pointer"
                    >
                      Or: {alt.label}
                    </button>
                  ))}

                  {topSuggestion.category !== noteCategory && (
                    <button
                      type="button"
                      onClick={() => setDismissedCategory(topSuggestion.category)}
                      aria-label="Dismiss category suggestion"
                      title="Dismiss suggestion"
                      className="p-1 text-neutral-500 hover:text-neutral-200 rounded-sm cursor-pointer"
                    >
                      <X size={12} aria-hidden="true" />
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Voice-to-Text Dictation Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 bg-black border border-neutral-800 rounded-md">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleToggleDictation}
                disabled={!anyVoiceSupported || isTranscribing || savingNote}
                aria-pressed={isListening}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                  isListening
                    ? 'bg-red-500/15 text-red-300 border-red-500/50 hover:bg-red-500/25'
                    : 'bg-neutral-900 text-neutral-100 border-neutral-700 hover:bg-neutral-800 hover:text-white'
                }`}
              >
                {isTranscribing ? (
                  <>
                    <Loader2 size={13} className="animate-spin" aria-hidden="true" />
                    <span>Transcribing...</span>
                  </>
                ) : isListening ? (
                  <>
                    <Square size={11} className="fill-current" aria-hidden="true" />
                    <span>Stop Dictating</span>
                  </>
                ) : anyVoiceSupported ? (
                  <>
                    <Mic size={13} aria-hidden="true" />
                    <span>Dictate Finding</span>
                  </>
                ) : (
                  <>
                    <MicOff size={13} aria-hidden="true" />
                    <span>Voice Unavailable</span>
                  </>
                )}
              </button>

              {isListening && (
                <div className="inline-flex items-center gap-2 text-xs">
                  <span className="relative flex h-2 w-2" aria-hidden="true">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-red-400 opacity-75" />
                    <span className="relative inline-flex rounded-full h-2 w-2 bg-red-500" />
                  </span>
                  <span className="font-mono text-red-300 tabular-nums">
                    {formatRecordingDuration(recordingSeconds)}
                  </span>
                  <span className="text-neutral-400 hidden sm:inline">
                    {voiceMode === 'live_speech'
                      ? 'Listening live · say "period" or "new line"'
                      : 'Recording audio · click Stop to transcribe'}
                  </span>
                </div>
              )}

              {!isListening && !isTranscribing && anyVoiceSupported && (
                <span className="text-[11px] text-neutral-400">
                  Speak findings hands-free to append into your note
                </span>
              )}
            </div>

            {liveSupported && audioSupported && (
              <div
                className="inline-flex items-center bg-neutral-950 border border-neutral-800 rounded-md p-0.5 text-[11px]"
                role="group"
                aria-label="Voice dictation engine"
              >
                <button
                  type="button"
                  disabled={isListening || isTranscribing}
                  onClick={() => {
                    setVoiceMode('live_speech');
                    setVoiceNotice(null);
                  }}
                  className={`px-2 py-1 rounded-xs font-medium transition-colors cursor-pointer disabled:opacity-50 ${
                    voiceMode === 'live_speech'
                      ? 'bg-neutral-800 text-white'
                      : 'text-neutral-500 hover:text-neutral-200'
                  }`}
                  title="Real-time browser speech recognition"
                >
                  Live
                </button>
                <button
                  type="button"
                  disabled={isListening || isTranscribing}
                  onClick={() => {
                    setVoiceMode('audio_recording');
                    setVoiceNotice(null);
                  }}
                  className={`px-2 py-1 rounded-xs font-medium transition-colors cursor-pointer disabled:opacity-50 ${
                    voiceMode === 'audio_recording'
                      ? 'bg-neutral-800 text-white'
                      : 'text-neutral-500 hover:text-neutral-200'
                  }`}
                  title="Record audio clip and transcribe with high accuracy"
                >
                  Record
                </button>
              </div>
            )}
          </div>

          {/* Note Textarea + Interim Live Transcript */}
          <div className="space-y-1.5">
            <textarea
              ref={textareaRef}
              rows={5}
              maxLength={NOTE_CONTENT_MAX_LEN}
              value={noteDraft}
              onChange={(e) => {
                onChangeDraft(e.target.value);
                if (noteError) onClearError();
              }}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                  e.preventDefault();
                  if (!savingNote && !isTranscribing && noteDraft.trim().length >= 2) {
                    handleFormSubmit();
                  }
                }
              }}
              placeholder={
                noteCategory === 'override_approve'
                  ? 'Type or dictate why this return is being approved (e.g., carrier confirmed weight scan error, verified VIP exception)...'
                  : noteCategory === 'override_deny'
                    ? 'Type or dictate why this return is being denied (e.g., POS receipt mismatch, confirmed serial swap on inspection)...'
                    : noteCategory === 'escalation'
                      ? 'Type or dictate escalation findings for Loss Prevention or Fraud Operations...'
                      : 'Type or dictate investigation findings for other analysts reviewing this return...'
              }
              aria-label={`Add analyst note for ${request.request_id}`}
              className="w-full px-3.5 py-2.5 text-sm bg-black border border-neutral-800 rounded-md text-neutral-100 placeholder:text-neutral-500 focus:border-neutral-400 focus:outline-none resize-y leading-relaxed"
            />

            {interimTranscript && (
              <div
                aria-live="polite"
                className="px-3 py-1.5 bg-neutral-900/70 border border-neutral-800 rounded-md text-xs text-neutral-300 italic"
              >
                <span className="not-italic font-mono text-[10px] uppercase tracking-wider text-neutral-500 mr-2">
                  Hearing
                </span>
                {interimTranscript}
              </div>
            )}
          </div>

          {/* Optional Override Decision Checkbox */}
          {canOverrideDecisions &&
            (noteCategory === 'override_approve' || noteCategory === 'override_deny') && (
              <label className="flex items-center gap-2 text-xs text-neutral-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={applyOverrideWithNote}
                  onChange={(e) => onChangeApplyOverride(e.target.checked)}
                  className="h-3.5 w-3.5 rounded-xs border-neutral-700 accent-white cursor-pointer"
                />
                <span>
                  Also apply{' '}
                  <span
                    className={
                      noteCategory === 'override_approve'
                        ? 'text-emerald-400 font-semibold'
                        : 'text-red-400 font-semibold'
                    }
                  >
                    {noteCategory === 'override_approve' ? 'Approve' : 'Deny'}
                  </span>{' '}
                  decision override to {request.request_id}
                </span>
              </label>
            )}

          {/* Voice Status / Error Feedback */}
          {voiceNotice && (
            <div
              role={voiceNotice.tone === 'error' ? 'alert' : 'status'}
              className={`flex items-start gap-2 px-3 py-2 rounded-md border text-xs ${
                voiceNotice.tone === 'error'
                  ? 'bg-red-950/20 border-red-500/35 text-red-300'
                  : 'bg-neutral-900/60 border-neutral-800 text-neutral-300'
              }`}
            >
              <AlertCircle size={13} className="mt-0.5 shrink-0" aria-hidden="true" />
              <span>{voiceNotice.text}</span>
            </div>
          )}

          {noteError && (
            <p role="alert" className="text-xs text-red-400">
              {noteError}
            </p>
          )}

          {/* Footer Actions */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-neutral-800">
            <div className="flex items-center gap-3">
              <span className="font-mono text-[11px] text-neutral-500 tabular-nums">
                {noteDraft.trim().length} / {NOTE_CONTENT_MAX_LEN}
              </span>
              {noteDraft.length > 0 && !isListening && (
                <button
                  type="button"
                  onClick={() => onChangeDraft('')}
                  className="text-[11px] text-neutral-500 hover:text-neutral-200 underline underline-offset-2 cursor-pointer"
                >
                  Clear
                </button>
              )}
              <span className="text-[11px] text-neutral-600 hidden sm:inline">
                Ctrl+Enter to save
              </span>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleClose}
                className="px-3 py-1.5 text-xs font-medium text-neutral-400 hover:text-white rounded-md hover:bg-neutral-900 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingNote || isTranscribing || noteDraft.trim().length < 2}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-black bg-white rounded-md hover:bg-neutral-200 disabled:opacity-40 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Send size={12} aria-hidden="true" />
                <span>
                  {savingNote
                    ? 'Saving...'
                    : applyOverrideWithNote &&
                        (noteCategory === 'override_approve' ||
                          noteCategory === 'override_deny')
                      ? 'Save Note & Override'
                      : 'Save Note'}
                </span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
