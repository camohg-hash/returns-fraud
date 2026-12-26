import { describeGeminiError, type GeminiFailure } from '../engine/geminiErrors.ts';

// Low-cost model by default (it accepts audio). Change it with GEMINI_TRANSCRIBE_MODEL.
export const TRANSCRIBE_MODEL = (process.env.GEMINI_TRANSCRIBE_MODEL ?? '').trim() || 'gemini-3.5-flash-lite';
const PROMPT =
  'Transcribe this fraud analyst investigation note accurately into plain text with standard punctuation. Return only the transcribed words with no preamble or commentary.';

/** The only part of the Google client this needs, so it can be tested without Google. */
export interface GeminiLike {
  models: { generateContent: (req: unknown) => Promise<{ text?: string | null }> };
}

export type TranscribeResult =
  | { ok: true; text: string }
  | { ok: false; empty: true }
  | { ok: false; empty?: false; failure: GeminiFailure };

export async function transcribeAudio(
  ai: GeminiLike,
  audio: { audioBase64: string; mimeType: string },
  settings: { apiVersion: string; secrets?: string[]; log?: (line: string) => void }
): Promise<TranscribeResult> {
  try {
    const response = await ai.models.generateContent({
      model: TRANSCRIBE_MODEL,
      contents: [{ role: 'user', parts: [{ inlineData: { mimeType: audio.mimeType, data: audio.audioBase64 } }, { text: PROMPT }] }],
    });
    const text = (response.text ?? '').trim();
    return text ? { ok: true, text } : { ok: false, empty: true };
  } catch (err) {
    const failure = describeGeminiError(err, {
      feature: 'voice transcription',
      model: TRANSCRIBE_MODEL,
      apiVersion: settings.apiVersion,
      secrets: settings.secrets,
    });
    (settings.log ?? console.error)(failure.logLine);
    return { ok: false, failure };
  }
}
