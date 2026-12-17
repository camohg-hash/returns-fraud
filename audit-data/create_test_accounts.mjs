// Recreate the audit sign-in accounts after a server restart (the server keeps accounts in memory).
//   node audit-data/create_test_accounts.mjs
// Each account is created already verified, using MERCHANT_ADMIN_VERIFICATION_KEY from .env.
// The first sign-in asks you to scan a QR code with an authenticator app.
import { register, TEST_PASSWORD } from './lib_auth.mjs';

const PASSWORD = TEST_PASSWORD;
const accounts = [
  ['aqsa.analyst', 'fraud_analyst', 'Fraud Analyst'],
  ['aqsaaltaf2000', 'store_manager', 'Store Manager'],
  ['aqsa.dev1998', 'support_agent', 'Support Agent'],
];

for (const [userId, role, label] of accounts) {
  const r = await register(userId, role, { password: PASSWORD });
  const result = r.json.ok ? 'created' : r.status === 409 ? 'already exists' : `failed: ${r.json.error}`;
  console.log(`${label.padEnd(14)} ${userId.padEnd(15)} ${PASSWORD}   ${result}`);
}
console.log('\nPlatform Administrator: Sign in with Google as the ADMIN_EMAIL from .env');
