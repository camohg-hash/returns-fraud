/**
 * API-09: the server refuses to start when a required secret is missing or too short.
 * Without these the API would accept every request unchecked.
 */
export const REQUIRED_SECRETS: Array<{ name: string; minLength: number; purpose: string }> = [
  { name: 'FRAUD_AGENT_API_KEY', minLength: 24, purpose: 'the master API key that protects /api/v1' },
  { name: 'RMS_WEBHOOK_SECRET', minLength: 24, purpose: 'the shared secret that signs incoming webhooks' },
  { name: 'AUTH_SESSION_SECRET', minLength: 32, purpose: 'the key that signs sign-in sessions' },
];

export function findSecretProblems(env: Record<string, string | undefined> = process.env): string[] {
  const problems: string[] = [];
  for (const s of REQUIRED_SECRETS) {
    const value = (env[s.name] ?? '').trim();
    if (!value) problems.push(`${s.name} is missing (${s.purpose}).`);
    else if (value.length < s.minLength) problems.push(`${s.name} is too short: it needs at least ${s.minLength} characters.`);
  }
  return problems;
}

export function assertRequiredSecrets(env: Record<string, string | undefined> = process.env): void {
  const problems = findSecretProblems(env);
  if (problems.length > 0) {
    throw new Error(
      `The server cannot start safely:\n - ${problems.join('\n - ')}\n` +
        'Make each value with: node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"\n' +
        'and put it in the .env file (see .env.example).'
    );
  }
}
