// API-09: start-up check. Run with:  npm run check:env
import 'dotenv/config';
import { findSecretProblems } from '../src/server/startupChecks.ts';

const problems = findSecretProblems();
if (problems.length) {
  console.error('Settings problems:\n - ' + problems.join('\n - '));
  process.exit(1);
}
console.log('All required secret settings are present.');
