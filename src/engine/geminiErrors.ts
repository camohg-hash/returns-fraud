/**
 * Turns a Gemini (Google AI) failure into a clear message for the user and a detailed line for the server log (AI-04).
 * The real Google error used to be hidden behind "try again", so a wrong API version looked like a key or quota problem.
 */
export type GeminiFailureKind =
  | 'model_or_version_not_found'
  | 'api_key_rejected'
  | 'permission_denied'
  | 'quota_exceeded'
  | 'bad_request'
  | 'timeout_or_network'
  | 'unknown';

export interface GeminiFailure {
  kind: GeminiFailureKind;
  /** HTTP status the app sends back. */
  httpStatus: number;
  /** Safe to show to the user. */
  userMessage: string;
  /** Full detail for the server log (secrets removed). */
  logLine: string;
}

export const GEMINI_API_VERSION_DEFAULT = 'v1beta';

/** Removes anything that looks like an API key from text before it is logged. */
export function redactSecrets(text: string, extraSecrets: string[] = []): string {
  let out = text.replace(/AIza[0-9A-Za-z_-]{20,}/g, '[key removed]').replace(/([?&]key=)[^&\s"']+/gi, '$1[key removed]');
  for (const s of extraSecrets) if (s && s.length >= 8) out = out.split(s).join('[key removed]');
  return out;
}

export function describeGeminiError(
  err: unknown,
  context: { feature: string; model: string; apiVersion: string; secrets?: string[] }
): GeminiFailure {
  const rawMessage = err instanceof Error ? err.message : typeof err === 'string' ? err : JSON.stringify(err ?? '');
  const statusField = (err as { status?: unknown; code?: unknown })?.status ?? (err as { code?: unknown })?.code;
  const statusNum = typeof statusField === 'number' ? statusField : Number.parseInt(String(statusField ?? ''), 10);
  const text = rawMessage;
  const has = (re: RegExp) => re.test(text);

  let kind: GeminiFailureKind = 'unknown';
  if (statusNum === 404 || has(/\bNOT_FOUND\b|is not found for API version|not supported for generateContent|models\/[^\s]+ is not found/i)) kind = 'model_or_version_not_found';
  else if (has(/API key not valid|API_KEY_INVALID|API key expired|invalid api key/i) || statusNum === 401) kind = 'api_key_rejected';
  else if (statusNum === 403 || has(/PERMISSION_DENIED/i)) kind = 'permission_denied';
  else if (statusNum === 429 || has(/RESOURCE_EXHAUSTED|quota/i)) kind = 'quota_exceeded';
  else if (statusNum === 400 || has(/INVALID_ARGUMENT/i)) kind = 'bad_request';
  else if (has(/ETIMEDOUT|ECONNRESET|ENOTFOUND|EAI_AGAIN|fetch failed|timed? ?out|network/i)) kind = 'timeout_or_network';

  const where = `${context.feature} (model ${context.model}, API ${context.apiVersion})`;
  const messages: Record<GeminiFailureKind, { status: number; msg: string }> = {
    model_or_version_not_found: {
      status: 502,
      msg: `The AI model for ${context.feature} is not available on API version ${context.apiVersion}. This is a server setting problem, not your key or quota. Ask the administrator to check GEMINI_API_VERSION and the model name.`,
    },
    api_key_rejected: { status: 502, msg: `Google rejected the server's Gemini API key. Ask the administrator to check GEMINI_API_KEY.` },
    permission_denied: { status: 403, msg: `Google refused the request for ${context.feature}: the key has no access to this model. Ask the administrator to check the key's permissions.` },
    quota_exceeded: { status: 429, msg: `The Gemini quota for ${context.feature} is used up. Try again shortly.` },
    bad_request: { status: 502, msg: `Google could not process this ${context.feature} request (bad input). Try a different recording or image.` },
    timeout_or_network: { status: 504, msg: `The server could not reach Google for ${context.feature}. Try again in a moment.` },
    unknown: { status: 502, msg: `${context.feature} failed for an unknown reason. The administrator can find the exact Google error in the server log.` },
  };
  const m = messages[kind];
  return {
    kind,
    httpStatus: m.status,
    userMessage: m.msg,
    logLine: redactSecrets(`[gemini] ${where} failed: ${kind}; status=${Number.isFinite(statusNum) ? statusNum : 'n/a'}; ${text}`.slice(0, 1200), context.secrets),
  };
}
