// CODE-01: runs the built-in scoring, rules, roles and validation tests (src/engine/testSuite.ts).
// Vite loads the files so the same code that runs in the browser is tested.
import { createServer } from 'vite';
import { fileURLToPath } from 'node:url';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const root = fileURLToPath(new URL('..', import.meta.url));
const vite = await createServer({ root, server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent', configFile: `${root}/vite.config.ts` });
// The web server never hands out src/server files, so browser code must not import them
// (a single such import leaves the whole page blank).
const badImports = [];
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name !== 'server') walk(full);
    } else if (/\.(ts|tsx)$/.test(name) && /from ['"][^'"]*\/server\//.test(readFileSync(full, 'utf8'))) {
      badImports.push(full.slice(root.length));
    }
  }
};
walk(join(root, 'src'));

// Every call to the console proxy must send the signed-in session, or the server answers 401.
const noSession = [];
const walkConsole = (dir) => {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name !== 'server') walkConsole(full);
      continue;
    }
    if (!/\.(ts|tsx)$/.test(name)) continue;
    const text = readFileSync(full, 'utf8');
    let at = text.indexOf("fetch('/api/console/try'");
    while (at >= 0) {
      const call = text.slice(at, at + 500);
      if (!/sessionAuthHeader|Authorization|consoleHeaders|buildConsoleHeaders|headers,/.test(call)) {
        noSession.push(`${full.slice(root.length)}:${text.slice(0, at).split('\n').length}`);
      }
      at = text.indexOf("fetch('/api/console/try'", at + 1);
    }
  }
};
walkConsole(join(root, 'src'));
if (noSession.length) {
  console.error(`FAIL console calls without the sign-in session: ${noSession.join(', ')}`);
  badImports.push(...noSession);
}
if (badImports.length) {
  console.error(`FAIL browser code imports server-only files: ${badImports.join(', ')}`);
  process.exitCode = 1;
}

try {
  const suite = await vite.ssrLoadModule('/src/engine/testSuite.ts');
  const models = await vite.ssrLoadModule('/src/engine/models.ts');
  const results = suite.runFraudAgentTestSuite(models.DEFAULT_RULE_CONFIG);
  const failed = results.filter((r) => r.passed === false);
  for (const f of failed) console.error(`FAIL ${f.name}: ${String(f.actual).slice(0, 200)}`);
  console.log(`${results.length - failed.length}/${results.length} unit tests passed`);
  // Anyone can sign in with Google: a new email gets its own member account, held until the admin verifies it.
  // Two administrators in ADMIN_EMAIL (comma-separated); both must get admin rights.
  process.env.ADMIN_EMAIL = 'boss.one@admins.example, Boss.Two@admins.example';
  const auth = await vite.ssrLoadModule('/src/server/rbacAuth.ts');
  const google = (uid, email) =>
    auth.verifyGoogleIdTokenAndIssueSession({
      idToken: 'test',
      customVerifier: async () => ({ uid, email, emailVerified: true, name: 'Test' }),
    });
  const ga = await google('unit-sub-a', 'samename@a.example');
  const gb = await google('unit-sub-b', 'samename@b.example');
  const googleOk = !ga.ok && ga.verificationRequired && !gb.ok && gb.verificationRequired;
  if (!googleOk) console.error('FAIL new Google sign-ins must be held for administrator verification');
  else console.log('Google sign-up check passed');
  const a1 = await google('unit-admin-1', 'boss.one@admins.example');
  const a2 = await google('unit-admin-2', 'boss.two@admins.example');
  const multiOk =
    auth.ADMIN_EMAILS.length === 2 &&
    a1.ok && a1.user.isAdmin === true &&
    a2.ok && a2.user.isAdmin === true &&
    auth.VERIFICATION_ADMIN_EMAIL === 'boss.one@admins.example' &&
    ga.ok === false;
  if (!multiOk) {
    console.error('FAIL every email in ADMIN_EMAIL must sign in as administrator', JSON.stringify({ n: auth.ADMIN_EMAILS.length, a1: a1.ok && a1.user.isAdmin, a2: a2.ok && a2.user.isAdmin }));
    process.exitCode = 1;
  } else console.log('Multiple admins check passed');

  process.exitCode = failed.length || badImports.length || !googleOk ? 1 : 0;
} finally {
  await vite.close();
}
