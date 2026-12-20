// API-17 test: every /api/v1 route in server.ts is in the API document, and the document lists no route that does not exist.
// Run with:  npm run test:openapi
import { readFileSync } from 'node:fs';
import { buildOpenApiSpec } from '../src/server/openapi.ts';

const src = readFileSync(new URL('../server.ts', import.meta.url), 'utf8');
const routes = new Set<string>();
for (const m of src.matchAll(/app\.(get|post|put|patch|delete)\(\s*'\/api\/v1(\/[^']*)'/g)) {
  routes.add(`${m[1].toUpperCase()} ${m[2].replace(/:([A-Za-z_]+)/g, '{$1}')}`);
}

const spec = buildOpenApiSpec('http://localhost') as { paths: Record<string, Record<string, unknown>> };
const documented = new Set<string>();
for (const [p, ops] of Object.entries(spec.paths)) {
  for (const method of Object.keys(ops)) {
    if (['get', 'post', 'put', 'patch', 'delete'].includes(method)) documented.add(`${method.toUpperCase()} ${p}`);
  }
}

const missing = [...routes].filter((r) => !documented.has(r)).sort();
const extra = [...documented].filter((r) => !routes.has(r)).sort();
console.log(`routes in server: ${routes.size}, documented: ${documented.size}`);
if (missing.length) console.log('NOT DOCUMENTED:\n  ' + missing.join('\n  '));
if (extra.length) console.log('DOCUMENTED BUT NO ROUTE:\n  ' + extra.join('\n  '));
const ok = missing.length === 0 && extra.length === 0 && routes.size > 20;
console.log(ok ? 'PASS API document matches the routes' : 'FAIL');
process.exit(ok ? 0 : 1);
