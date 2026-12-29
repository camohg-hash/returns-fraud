// AI-04 test: a short audio clip goes through the real transcription code with a pretend Google client.
// Run with:  npm run test:ai
import { transcribeAudio, TRANSCRIBE_MODEL, type GeminiLike } from '../src/server/transcribe.ts';
import { validateAudioTranscriptionPayload } from '../src/engine/voiceDictation.ts';
import { pickImageModel, IMAGE_MODEL, IMAGE_MODEL_HD } from '../src/server/imageModels.ts';
import { imageUnits, reserveImageUnits, releaseImageUnits } from '../src/server/imageUsage.ts';

// 0.1 second of silence as a real WAV file (8 kHz, 16-bit mono).
function shortWav(): string {
  const samples = 800;
  const data = Buffer.alloc(samples * 2);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(8000, 24); h.writeUInt32LE(16000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]).toString('base64');
}

let pass = 0, fail = 0;
const ok = (name: string, cond: boolean, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${cond ? '' : '  ' + extra}`); };

const clip = validateAudioTranscriptionPayload({ mimeType: 'audio/wav', audioBase64: shortWav() });
ok('short WAV clip passes the audio check', clip.ok);
if (!clip.ok) process.exit(1);

const logs: string[] = [];
const run = (fake: GeminiLike, version = 'v1') =>
  transcribeAudio(fake, clip, { apiVersion: version, secrets: ['SECRET-KEY-VALUE-1234'], log: (l) => logs.push(l) });

let seen: unknown;
const good: GeminiLike = { models: { generateContent: async (req) => { seen = req; return { text: ' Box arrived empty. ' }; } } };
let r = await run(good, 'v1beta');
ok('good answer is returned trimmed', r.ok && r.text === 'Box arrived empty.');
ok('audio and model are sent to Google', JSON.stringify(seen).includes(TRANSCRIBE_MODEL) && JSON.stringify(seen).includes('audio/wav'));
ok('message is sent with role user (Vertex AI needs it)', JSON.stringify(seen).includes('"role":"user"'));

r = await run({ models: { generateContent: async () => ({ text: '  ' }) } });
ok('silence gives "empty", not an error', !r.ok && !!r.empty);

const wrongVersion: GeminiLike = { models: { generateContent: async () => { throw Object.assign(new Error('models/gemini-3.5-transcribe is not found for API version v1, or is not supported for generateContent'), { status: 404 }); } } };
r = await run(wrongVersion, 'v1');
ok('wrong API version is reported as such (not key/quota)', !r.ok && !r.empty && r.failure.kind === 'model_or_version_not_found' && /API version v1/.test(r.failure.userMessage));
ok('real Google error is written to the log', logs.some((l) => l.includes('is not found for API version v1') && l.includes('status=404')));

logs.length = 0;
r = await run({ models: { generateContent: async () => { throw new Error('API key not valid SECRET-KEY-VALUE-1234'); } } });
ok('bad key reported as a key problem', !r.ok && !r.empty && r.failure.kind === 'api_key_rejected');
ok('API key never appears in the log', logs.length === 1 && !logs[0].includes('SECRET-KEY-VALUE-1234'));

r = await run({ models: { generateContent: async () => { throw Object.assign(new Error('RESOURCE_EXHAUSTED'), { status: 429 }); } } });
ok('quota reported as 429', !r.ok && !r.empty && r.failure.httpStatus === 429);

// Image model choice: low-cost for 1K, the larger model for 2K / 4K and the extra shapes
ok('image: 1K square uses the low-cost model', pickImageModel('1K', '1:1') === IMAGE_MODEL);
ok('image: 2K and 4K use the larger model', pickImageModel('2K', '1:1') === IMAGE_MODEL_HD && pickImageModel('4K', '16:9') === IMAGE_MODEL_HD);
ok('image: extra-wide 1K shape uses the larger model', pickImageModel('1K', '4:1') === IMAGE_MODEL_HD && pickImageModel('1K', '1:8') === IMAGE_MODEL_HD);
ok('image: the two models differ', IMAGE_MODEL !== IMAGE_MODEL_HD);

// Daily image limits (small numbers for the test)
process.env.IMAGE_DAILY_PER_USER = '5';
process.env.IMAGE_DAILY_PER_SHOP = '7';
process.env.IMAGE_DAILY_TOTAL = '12';
ok('image limit: 1K = 1, 2K = 2, 4K = 4 units', imageUnits('1K') === 1 && imageUnits('2K') === 2 && imageUnits('4K') === 4);
const r1 = reserveImageUnits({ userId: 'a', shopId: 's1', isAdmin: false, units: 4 });
ok('image limit: a 4K image fits in the daily allowance', r1.ok);
ok('image limit: a person cannot go over their daily units', !reserveImageUnits({ userId: 'a', shopId: 's1', isAdmin: false, units: 2 }).ok);
ok('image limit: a smaller image still fits', reserveImageUnits({ userId: 'a', shopId: 's1', isAdmin: false, units: 1 }).ok);
ok('image limit: the shop limit stops a second person', reserveImageUnits({ userId: 'b', shopId: 's1', isAdmin: false, units: 2 }).ok && !reserveImageUnits({ userId: 'c', shopId: 's1', isAdmin: false, units: 1 }).ok);
if (r1.ok) releaseImageUnits(r1.reservation);
ok('image limit: a failed image gives its units back', reserveImageUnits({ userId: 'c', shopId: 's1', isAdmin: false, units: 1 }).ok);
ok('image limit: the administrator is held only by the whole-app total', reserveImageUnits({ userId: 'admin', shopId: null, isAdmin: true, units: 4 }).ok && !reserveImageUnits({ userId: 'admin', shopId: null, isAdmin: true, units: 5 }).ok);
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
