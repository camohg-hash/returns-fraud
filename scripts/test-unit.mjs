// CODE-01: runs the built-in scoring, rules, roles and validation tests (src/engine/testSuite.ts).
// Vite loads the files so the same code that runs in the browser is tested.
import { createServer } from 'vite';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const vite = await createServer({ root, server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent', configFile: `${root}/vite.config.ts` });
try {
  const suite = await vite.ssrLoadModule('/src/engine/testSuite.ts');
  const models = await vite.ssrLoadModule('/src/engine/models.ts');
  const results = suite.runFraudAgentTestSuite(models.DEFAULT_RULE_CONFIG);
  const failed = results.filter((r) => r.passed === false);
  for (const f of failed) console.error(`FAIL ${f.name}: ${String(f.actual).slice(0, 200)}`);
  console.log(`${results.length - failed.length}/${results.length} unit tests passed`);
  process.exitCode = failed.length ? 1 : 0;
} finally {
  await vite.close();
}
