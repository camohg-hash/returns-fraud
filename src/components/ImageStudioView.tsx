import { ChangeEvent, useCallback, useEffect, useRef, useState } from 'react';
import { copyText } from '../copyText';
import {
  Check,
  Copy,
  Download,
  CloudCheck,
  CloudOff,
  ImagePlus,
  Link2,
  Loader2,
  Pencil,
  Trash2,
  Unlink,
  Wand2,
} from 'lucide-react';
import { analyzePromptInjection } from '../engine/promptSecurity';
import { toast, useToast } from '../toast';

type StudioMode = 'create' | 'edit';
type AspectRatioOption = '1:1' | '16:9' | '4:3' | '3:4' | '9:16' | '4:1' | '1:4';
type ImageSizeOption = '1K' | '2K' | '4K';

interface GeneratedAsset {
  id: string;
  mode: StudioMode;
  prompt: string;
  imageDataUrl: string;
  mimeType: string;
  textResponse: string;
  aspectRatio: AspectRatioOption;
  imageSize: ImageSizeOption;
  createdAt: string;
  /** Saved on the server (survives a reload). */
  serverId?: string;
  saveState?: 'saving' | 'saved' | 'failed';
  /** The return this image is attached to. */
  requestId?: string | null;
}

interface SavedImageMeta {
  id: string;
  requestId: string | null;
  mime: string;
  createdAt: string;
  prompt: string;
  mode: 'create' | 'edit';
  aspectRatio: string;
  imageSize: string;
}

/** Makes a smaller JPEG (at most 2048 px on the long side) so saved images stay light. */
async function compressForSaving(dataUrl: string): Promise<string> {
  try {
    const img = new Image();
    img.src = dataUrl;
    await img.decode();
    const scale = Math.min(1, 2048 / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return dataUrl;
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.88);
  } catch {
    return dataUrl;
  }
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => (typeof r.result === 'string' ? resolve(r.result) : reject(new Error('read failed')));
    r.onerror = () => reject(new Error('read failed'));
    r.readAsDataURL(blob);
  });
}

const ASPECT_RATIOS: AspectRatioOption[] = ['1:1', '16:9', '4:3', '3:4', '9:16', '4:1', '1:4'];
const IMAGE_SIZES: ImageSizeOption[] = ['1K', '2K', '4K'];

// Mirrors src/server/imageModels.ts: 1K in a standard shape uses the low-cost model,
// 2K / 4K and the extra-wide or extra-tall shapes use a larger model that costs more.
const LOW_COST_RATIOS = new Set<AspectRatioOption>(['1:1', '16:9', '4:3', '3:4', '9:16']);
function usesLowCostModel(size: ImageSizeOption, ratio: AspectRatioOption): boolean {
  return size === '1K' && LOW_COST_RATIOS.has(ratio);
}
function modelLabel(size: ImageSizeOption, ratio: AspectRatioOption): string {
  return usesLowCostModel(size, ratio) ? 'Gemini Flash Lite Image' : 'Gemini Flash Image';
}

const QUICK_PROMPTS: Array<{ label: string; mode: StudioMode; prompt: string }> = [
  {
    label: 'Serial Intake Guide',
    mode: 'create',
    prompt:
      'Clean technical warehouse inspection poster showing how to verify a laptop serial number label against a packing slip under bright studio lighting, crisp minimalist Swiss editorial graphic layout, obsidian black and crisp white surfaces.',
  },
  {
    label: 'Packaging Seal Check',
    mode: 'create',
    prompt:
      'Overhead studio product photograph of a high-value electronics retail box with a tamper-evident security seal on a clean matte black inspection mat, sharp focus, natural soft diffused lighting.',
  },
  {
    label: 'RMS Architecture Visual',
    mode: 'create',
    prompt:
      'Minimalist isometric technical illustration of an e-commerce returns parcel moving through an automated optical inspection station into three clean sorting lanes, matte black, brushed aluminum, and crisp white accents.',
  },
  {
    label: 'Highlight Damage Area',
    mode: 'edit',
    prompt:
      'Cleanly brighten the lighting, increase sharpness on the packaging seal and label area, and place the item against a clean matte dark warehouse inspection surface.',
  },
];

interface ImageStudioViewProps {
  authToken?: string | null;
  readOnly?: boolean;
  /** Return IDs in the queue, offered when attaching an image to a return. */
  queueRequestIds?: string[];
}

export function ImageStudioView({ authToken, readOnly = false, queueRequestIds = [] }: ImageStudioViewProps) {
  const [mode, setMode] = useState<StudioMode>('create');
  const [prompt, setPrompt] = useState('');
  const [aspectRatio, setAspectRatio] = useState<AspectRatioOption>('1:1');
  const [imageSize, setImageSize] = useState<ImageSizeOption>('1K');

  const [sourceImage, setSourceImage] = useState<{
    dataUrl: string;
    mimeType: string;
    name: string;
  } | null>(null);

  const [isGenerating, setIsGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useToast(error, 'error');
  const [history, setHistory] = useState<GeneratedAsset[]>([]);
  const [activeAssetId, setActiveAssetId] = useState<string | null>(null);
  const [copiedPrompt, setCopiedPrompt] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const activeAsset =
    history.find((item) => item.id === activeAssetId) ?? history[0] ?? null;

  // ---- Saved images (server): load them back after a reload, save new ones, attach to a return, delete.
  const [attachDraft, setAttachDraft] = useState('');
  const [attachBusy, setAttachBusy] = useState(false);
  const jsonHeaders = useCallback(
    (): Record<string, string> => ({
      'Content-Type': 'application/json',
      'X-Requested-With': 'ReturnsFraudConsole',
      ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
    }),
    [authToken]
  );

  useEffect(() => {
    if (!authToken || readOnly) return;
    let cancelled = false;
    void (async () => {
      const res = await fetch('/api/evidence-images?limit=40', { headers: { Authorization: `Bearer ${authToken}` } }).catch(() => null);
      if (!res?.ok) return;
      const j = (await res.json().catch(() => ({}))) as { images?: SavedImageMeta[] };
      const loaded: GeneratedAsset[] = [];
      for (const m of j.images ?? []) {
        if (cancelled) return;
        const f = await fetch(`/api/evidence-images/${encodeURIComponent(m.id)}/file`, { headers: { Authorization: `Bearer ${authToken}` } }).catch(() => null);
        if (!f?.ok) continue;
        const dataUrl = await blobToDataUrl(await f.blob()).catch(() => null);
        if (!dataUrl) continue;
        loaded.push({
          id: m.id,
          serverId: m.id,
          saveState: 'saved',
          requestId: m.requestId,
          mode: m.mode,
          prompt: m.prompt,
          imageDataUrl: dataUrl,
          mimeType: m.mime,
          textResponse: '',
          aspectRatio: (m.aspectRatio || '1:1') as AspectRatioOption,
          imageSize: (m.imageSize || '1K') as ImageSizeOption,
          createdAt: new Date(m.createdAt).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }),
        });
      }
      if (cancelled) return;
      setHistory((prev) => {
        const have = new Set(prev.map((p) => p.serverId).filter(Boolean));
        return [...prev, ...loaded.filter((l) => !have.has(l.serverId))];
      });
    })();
    return () => {
      cancelled = true;
    };
  }, [authToken, readOnly]);

  const updateAsset = (id: string, patch: Partial<GeneratedAsset>) =>
    setHistory((prev) => prev.map((a) => (a.id === id ? { ...a, ...patch } : a)));

  const saveAsset = async (asset: GeneratedAsset, model?: string) => {
    if (!authToken) return;
    updateAsset(asset.id, { saveState: 'saving' });
    try {
      const imageDataUrl = await compressForSaving(asset.imageDataUrl);
      const res = await fetch('/api/evidence-images', {
        method: 'POST',
        headers: jsonHeaders(),
        body: JSON.stringify({
          imageDataUrl,
          prompt: asset.prompt,
          mode: asset.mode,
          aspectRatio: asset.aspectRatio,
          imageSize: asset.imageSize,
          model,
          requestId: asset.requestId || undefined,
        }),
      });
      const j = (await res.json().catch(() => ({}))) as { image?: { id: string; requestId: string | null }; error?: string };
      if (!res.ok || !j.image) {
        updateAsset(asset.id, { saveState: 'failed' });
        toast.error(j.error ?? 'The image could not be saved.');
        return;
      }
      updateAsset(asset.id, { saveState: 'saved', serverId: j.image.id, requestId: j.image.requestId });
    } catch {
      updateAsset(asset.id, { saveState: 'failed' });
    }
  };

  const attachAsset = async (asset: GeneratedAsset, requestId: string | null) => {
    if (!asset.serverId || attachBusy) return;
    setAttachBusy(true);
    try {
      const res = await fetch(`/api/evidence-images/${encodeURIComponent(asset.serverId)}`, {
        method: 'PATCH',
        headers: jsonHeaders(),
        body: JSON.stringify({ requestId }),
      });
      const j = (await res.json().catch(() => ({}))) as { image?: { requestId: string | null }; error?: string };
      if (!res.ok || !j.image) {
        toast.error(j.error ?? 'Could not attach the image.');
        return;
      }
      updateAsset(asset.id, { requestId: j.image.requestId });
      setAttachDraft('');
      toast.success(j.image.requestId ? `Attached to ${j.image.requestId}` : 'Image detached from the return');
    } finally {
      setAttachBusy(false);
    }
  };

  const deleteAsset = async (asset: GeneratedAsset) => {
    if (asset.serverId) {
      if (!window.confirm('Delete this saved image? It is removed for everyone and from any return it is attached to.')) return;
      const res = await fetch(`/api/evidence-images/${encodeURIComponent(asset.serverId)}`, { method: 'DELETE', headers: jsonHeaders() });
      const j = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        toast.error(j.error ?? 'Could not delete the image.');
        return;
      }
    }
    setHistory((prev) => prev.filter((a) => a.id !== asset.id));
    if (activeAssetId === asset.id) setActiveAssetId(null);
    toast.success('Image deleted');
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      setError('Please upload a PNG, JPEG, or WebP image.');
      e.target.value = '';
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      setError('Image must be 10 MB or smaller.');
      e.target.value = '';
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setSourceImage({
          dataUrl: reader.result,
          mimeType: file.type,
          name: file.name,
        });
        setMode('edit');
        setError(null);
      }
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const handleGenerate = async () => {
    if (readOnly) {
      setError('Read-only mode: Only the Platform Administrator can generate or edit evidence visuals.');
      return;
    }
    const trimmed = prompt.trim();
    if (!trimmed) {
      setError('Enter a text prompt describing the image to create or edit.');
      return;
    }
    if (mode === 'edit' && !sourceImage) {
      setError('Upload a source image or select a generated image to edit.');
      return;
    }

    const injectionCheck = analyzePromptInjection(trimmed);
    if (injectionCheck.blocked) {
      setError(
        'Prompt blocked by security policy: remove instruction overrides, control delimiters, secret-extraction probes, or hidden Unicode characters, and describe only the visual scene or photo edit.'
      );
      return;
    }

    setIsGenerating(true);
    setError(null);

    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-Requested-With': 'ReturnsFraudConsole',
      };
      if (authToken) {
        headers['Authorization'] = `Bearer ${authToken}`;
      }

      const resp = await fetch('/api/images/generate', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          prompt: injectionCheck.cleanedText,
          aspectRatio,
          imageSize,
          sourceImage:
            mode === 'edit' && sourceImage
              ? {
                  data: sourceImage.dataUrl,
                  mimeType: sourceImage.mimeType,
                }
              : null,
        }),
      });

      const data = await resp.json();
      // Large images keep the connection open, so a failure can arrive with HTTP 200 and an "error" field.
      if (!resp.ok || typeof data?.error === 'string') {
        const status = typeof data?.http_status === 'number' ? data.http_status : resp.status;
        setError(data?.error || `Image request failed with HTTP ${status}.`);
        return;
      }

      const safeDataUrl =
        typeof data?.imageDataUrl === 'string' &&
        /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(data.imageDataUrl)
          ? data.imageDataUrl
          : null;
      if (!safeDataUrl) {
        setError('Server returned an invalid image payload.');
        return;
      }

      const created: GeneratedAsset = {
        id: `img_${Date.now().toString(36)}`,
        mode,
        prompt: injectionCheck.cleanedText,
        imageDataUrl: safeDataUrl,
        mimeType: data.mimeType || 'image/png',
        textResponse: typeof data.textResponse === 'string' ? data.textResponse : '',
        aspectRatio,
        imageSize,
        createdAt: new Date().toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
        }),
      };

      setHistory((prev) => [created, ...prev]);
      setActiveAssetId(created.id);
      // Save it on the server so it survives a reload and can be attached to a return.
      void saveAsset(created, typeof data.model === 'string' ? data.model : undefined);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to reach image generation server.'
      );
    } finally {
      setIsGenerating(false);
    }
  };

  const handleEditAsset = (asset: GeneratedAsset) => {
    setSourceImage({
      dataUrl: asset.imageDataUrl,
      mimeType: asset.mimeType,
      name: `${asset.id}.png`,
    });
    setMode('edit');
    setPrompt('');
    setError(null);
  };

  const handleDownload = (asset: GeneratedAsset) => {
    const ext = asset.mimeType === 'image/jpeg' ? 'jpg' : asset.mimeType === 'image/webp' ? 'webp' : 'png';
    const link = document.createElement('a');
    link.href = asset.imageDataUrl;
    link.download = `returns_studio_${asset.id}.${ext}`;
    link.click();
  };

  const handleCopyPrompt = async (text: string) => {
    if (await copyText(text, { silent: true })) {
      setCopiedPrompt(true);
      window.setTimeout(() => setCopiedPrompt(false), 1600);
    } else {
      setCopiedPrompt(false);
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      {/* Left Column: Prompt & Image Controls */}
      <section className="lg:col-span-5 bg-neutral-950 border border-neutral-800 rounded-lg divide-y divide-neutral-800">
        <div className="p-5 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-white">
                Create &amp; Edit Images
              </h2>
              <p className="mt-0.5 text-xs text-neutral-400">
                Generate inspection guides, intake diagrams, or edit uploaded return evidence photos.
              </p>
            </div>
          </div>

          {readOnly && (
            <div className="px-3 py-2 bg-black border border-neutral-800 rounded-md text-xs text-neutral-400">
              Read-only mode: Only the Platform Administrator can create or edit evidence images.
            </div>
          )}

          {/* Mode Toggle */}
          <div className="grid grid-cols-2 gap-1 p-1 bg-neutral-900 border border-neutral-800 rounded-md">
            <button
              type="button"
              onClick={() => {
                setMode('create');
                setError(null);
              }}
              className={`py-1.5 text-xs font-medium rounded-sm transition-colors whitespace-nowrap cursor-pointer ${
                mode === 'create'
                  ? 'bg-white text-black'
                  : 'text-neutral-400 hover:text-white'
              }`}
            >
              Create from Prompt
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('edit');
                setError(null);
              }}
              className={`py-1.5 text-xs font-medium rounded-sm transition-colors whitespace-nowrap cursor-pointer ${
                mode === 'edit'
                  ? 'bg-white text-black'
                  : 'text-neutral-400 hover:text-white'
              }`}
            >
              Edit Image
            </button>
          </div>

          {/* Source Image Uploader (Edit Mode) */}
          {mode === 'edit' && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-xs font-medium text-neutral-300">
                  Source Image
                </label>
                {sourceImage && (
                  <button
                    type="button"
                    onClick={() => setSourceImage(null)}
                    className="inline-flex items-center gap-1 text-xs text-neutral-400 hover:text-red-400 cursor-pointer"
                  >
                    <Trash2 size={12} aria-hidden="true" />
                    <span>Remove</span>
                  </button>
                )}
              </div>

              <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                onChange={handleFileChange}
                className="hidden"
              />

              {sourceImage ? (
                <div className="border border-neutral-800 rounded-md overflow-hidden bg-black">
                  <img
                    src={sourceImage.dataUrl}
                    alt="Source image selected for editing"
                    className="w-full h-44 object-contain bg-black"
                  />
                  <div className="px-3 py-2 border-t border-neutral-800 flex items-center justify-between text-xs">
                    <span className="font-mono text-neutral-400 truncate">
                      {sourceImage.name}
                    </span>
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="font-medium text-white hover:text-neutral-300 whitespace-nowrap ml-2 cursor-pointer"
                    >
                      Replace
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="w-full py-8 px-4 border border-dashed border-neutral-700 rounded-md bg-black hover:bg-neutral-900/70 transition-colors flex flex-col items-center justify-center gap-2 text-center cursor-pointer"
                >
                  <ImagePlus size={20} className="text-neutral-400" aria-hidden="true" />
                  <span className="text-xs font-medium text-neutral-200">
                    Upload PNG, JPEG, or WebP to edit
                  </span>
                  <span className="text-xs text-neutral-500">Up to 10 MB</span>
                </button>
              )}
            </div>
          )}

          {/* Prompt Input */}
          <div>
            <label
              htmlFor="studio-prompt"
              className="block text-xs font-medium text-neutral-300 mb-1.5"
            >
              {mode === 'create' ? 'Image Prompt' : 'Edit Instructions'}
            </label>
            <textarea
              id="studio-prompt"
              rows={4}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder={
                mode === 'create'
                  ? 'Describe the image you want to create...'
                  : 'Describe what to change, annotate, remove, or restyle in the uploaded image...'
              }
              className="w-full p-3 text-sm bg-black text-neutral-100 border border-neutral-800 rounded-md placeholder:text-neutral-500 focus:border-neutral-400 focus:outline-none resize-y"
            />
          </div>

          {/* Quick Prompt Starters */}
          <div className="space-y-1.5">
            <span className="text-xs text-neutral-400">Quick prompts:</span>
            <div className="flex flex-wrap gap-1.5">
              {QUICK_PROMPTS.filter((q) => q.mode === mode).map((item) => (
                <button
                  key={item.label}
                  type="button"
                  onClick={() => setPrompt(item.prompt)}
                  className="px-2.5 py-1 text-xs font-medium text-neutral-200 bg-neutral-900 border border-neutral-800 rounded-md hover:bg-neutral-800 whitespace-nowrap cursor-pointer"
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          {/* Aspect Ratio & Resolution */}
          <div className="grid grid-cols-2 gap-4 pt-1">
            <div>
              <label
                htmlFor="aspect-ratio-select"
                className="block text-xs font-medium text-neutral-300 mb-1"
              >
                Aspect Ratio
              </label>
              <select
                id="aspect-ratio-select"
                value={aspectRatio}
                onChange={(e) => setAspectRatio(e.target.value as AspectRatioOption)}
                className="w-full h-9 px-2.5 text-xs font-mono bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
              >
                {ASPECT_RATIOS.map((ratio) => (
                  <option key={ratio} value={ratio}>
                    {ratio}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="image-size-select"
                className="block text-xs font-medium text-neutral-300 mb-1"
              >
                Resolution
              </label>
              <select
                id="image-size-select"
                value={imageSize}
                onChange={(e) => setImageSize(e.target.value as ImageSizeOption)}
                className="w-full h-9 px-2.5 text-xs font-mono bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
              >
                {IMAGE_SIZES.map((sz) => (
                  <option key={sz} value={sz}>
                    {sz === '1K' ? '1K (low cost)' : `${sz} (costs more)`}
                  </option>
                ))}
              </select>
              {!usesLowCostModel(imageSize, aspectRatio) && (
                <p className="mt-1 text-[11px] text-amber-300/90">
                  {imageSize !== '1K' ? `${imageSize} images` : `The ${aspectRatio} shape`} use a larger model and cost more per image.
                </p>
              )}
            </div>
          </div>

          {error && (
            <div className="p-3 bg-red-950/60 border border-red-900/80 rounded-md text-xs text-red-200">
              {error}
            </div>
          )}

          <button
            type="button"
            disabled={isGenerating}
            onClick={() => void handleGenerate()}
            className="w-full h-10 inline-flex items-center justify-center gap-2 px-4 text-xs font-semibold text-black bg-white rounded-md hover:bg-neutral-200 disabled:opacity-50 transition-colors cursor-pointer"
          >
            {isGenerating ? (
              <>
                <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                <span>{mode === 'create' ? 'Generating image...' : 'Applying edit...'}</span>
              </>
            ) : (
              <>
                <Wand2 size={14} aria-hidden="true" />
                <span>{mode === 'create' ? 'Generate Image' : 'Apply Image Edit'}</span>
              </>
            )}
          </button>
        </div>

        <div className="px-5 py-3 bg-black/50 flex items-center justify-between text-xs text-neutral-400">
          <span>Model</span>
          <span className="font-mono text-neutral-200">
            {modelLabel(imageSize, aspectRatio)}
            <span className="ml-2 text-neutral-500">
              {usesLowCostModel(imageSize, aspectRatio) ? '(low cost)' : '(costs more)'}
            </span>
          </span>
        </div>
      </section>

      {/* Right Column: Result Canvas & Session Gallery */}
      <section className="lg:col-span-7 bg-neutral-950 border border-neutral-800 rounded-lg divide-y divide-neutral-800 overflow-hidden">
        <div className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs text-neutral-400">
            {activeAsset ? (
              <span className="font-mono tabular-nums">
                {activeAsset.mode === 'create' ? 'Generated' : 'Edited'} · {activeAsset.aspectRatio} · {activeAsset.imageSize} · {activeAsset.createdAt}
              </span>
            ) : (
              <span className="font-medium text-white">Output Canvas</span>
            )}
          </div>

          {activeAsset && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => handleEditAsset(activeAsset)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-neutral-200 bg-neutral-900 border border-neutral-800 rounded-md hover:bg-neutral-800 whitespace-nowrap cursor-pointer"
              >
                <Pencil size={12} aria-hidden="true" />
                <span>Edit Result</span>
              </button>
              <button
                type="button"
                onClick={() => void handleCopyPrompt(activeAsset.prompt)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-neutral-200 bg-neutral-900 border border-neutral-800 rounded-md hover:bg-neutral-800 whitespace-nowrap cursor-pointer"
              >
                {copiedPrompt ? (
                  <>
                    <Check size={12} className="text-emerald-400" aria-hidden="true" />
                    <span>Copied</span>
                  </>
                ) : (
                  <>
                    <Copy size={12} aria-hidden="true" />
                    <span>Copy Prompt</span>
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={() => handleDownload(activeAsset)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-black bg-white rounded-md hover:bg-neutral-200 whitespace-nowrap cursor-pointer"
              >
                <Download size={12} aria-hidden="true" />
                <span>Download</span>
              </button>
            </div>
          )}
        </div>

        {/* Main Preview Canvas */}
        <div className="p-5 bg-black min-h-[400px] flex flex-col items-center justify-center">
          {isGenerating ? (
            <div className="text-center space-y-2">
              <Loader2 size={24} className="animate-spin text-neutral-400 mx-auto" aria-hidden="true" />
              <p className="text-sm font-medium text-neutral-100">
                Rendering with {modelLabel(imageSize, aspectRatio)}...
              </p>
              <p className="text-xs text-neutral-500 font-mono">
                {aspectRatio} · {imageSize}
              </p>
            </div>
          ) : activeAsset ? (
            <div className="w-full space-y-3">
              <div className="bg-neutral-950 border border-neutral-800 rounded-md overflow-hidden flex items-center justify-center p-2">
                <img
                  src={activeAsset.imageDataUrl}
                  alt={activeAsset.prompt}
                  className="max-h-[480px] w-auto object-contain rounded-xs"
                />
              </div>
              <p className="text-xs text-neutral-300 leading-relaxed">
                <span className="font-medium text-white">Prompt: </span>
                {activeAsset.prompt}
              </p>
              {activeAsset.textResponse && (
                <p className="text-xs text-neutral-400 leading-relaxed">
                  <span className="font-medium text-neutral-200">Model note: </span>
                  {activeAsset.textResponse}
                </p>
              )}
              {!readOnly && (
                <div className="pt-2 border-t border-neutral-900 flex flex-wrap items-center gap-2 text-xs">
                  {activeAsset.saveState === 'saving' && (
                    <span className="inline-flex items-center gap-1 text-neutral-400"><Loader2 size={12} className="animate-spin" aria-hidden="true" /> Saving...</span>
                  )}
                  {activeAsset.saveState === 'saved' && (
                    <span className="inline-flex items-center gap-1 text-emerald-400"><CloudCheck size={13} aria-hidden="true" /> Saved</span>
                  )}
                  {activeAsset.saveState === 'failed' && (
                    <button type="button" onClick={() => void saveAsset(activeAsset)} className="inline-flex items-center gap-1 text-amber-300 hover:text-amber-200 cursor-pointer">
                      <CloudOff size={13} aria-hidden="true" /> Not saved. Retry
                    </button>
                  )}
                  {activeAsset.serverId && (
                    activeAsset.requestId ? (
                      <span className="inline-flex items-center gap-2 ml-auto">
                        <span className="text-neutral-300">Attached to <span className="font-mono text-white">{activeAsset.requestId}</span></span>
                        <button type="button" disabled={attachBusy} onClick={() => void attachAsset(activeAsset, null)} className="inline-flex items-center gap-1 h-7 px-2 text-neutral-300 border border-neutral-800 rounded-md hover:border-neutral-600 disabled:opacity-50 cursor-pointer">
                          <Unlink size={12} aria-hidden="true" /> Detach
                        </button>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-2 ml-auto">
                        <label htmlFor="attach-return" className="text-neutral-400">Attach to return</label>
                        <input id="attach-return" list="attach-return-ids" value={attachDraft} onChange={(e) => setAttachDraft(e.target.value)} placeholder="Return ID" className="h-7 w-40 px-2 font-mono bg-black border border-neutral-800 rounded-md text-white focus:border-neutral-400 focus:outline-none" />
                        <datalist id="attach-return-ids">
                          {queueRequestIds.slice(0, 300).map((id) => <option key={id} value={id} />)}
                        </datalist>
                        <button type="button" disabled={attachBusy || !attachDraft.trim()} onClick={() => void attachAsset(activeAsset, attachDraft.trim())} className="inline-flex items-center gap-1 h-7 px-2 text-neutral-200 bg-neutral-900 border border-neutral-700 rounded-md hover:bg-neutral-800 disabled:opacity-50 cursor-pointer">
                          <Link2 size={12} aria-hidden="true" /> Attach
                        </button>
                      </span>
                    )
                  )}
                  <button type="button" onClick={() => void deleteAsset(activeAsset)} className="inline-flex items-center gap-1 h-7 px-2 text-red-300 border border-neutral-800 rounded-md hover:border-red-800 cursor-pointer">
                    <Trash2 size={12} aria-hidden="true" /> Delete
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="text-center max-w-sm space-y-2">
              <p className="text-sm font-medium text-white">
                No image rendered yet
              </p>
              <p className="text-xs text-neutral-400 leading-relaxed">
                Enter a text prompt to generate a new image, or switch to Edit Image to upload and transform an existing photo with text instructions.
              </p>
            </div>
          )}
        </div>

        {/* Session History Strip */}
        {history.length > 0 && (
          <div className="p-4 bg-neutral-950">
            <p className="text-xs font-medium text-neutral-400 mb-2.5">
              Saved images ({history.length})
            </p>
            <div className="flex items-center gap-3 overflow-x-auto pb-1">
              {history.map((item) => {
                const selected = item.id === activeAsset?.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setActiveAssetId(item.id)}
                    className={`shrink-0 w-20 h-20 rounded-md overflow-hidden border transition-colors cursor-pointer ${
                      selected
                        ? 'border-white ring-2 ring-white/25'
                        : 'border-neutral-800 hover:border-neutral-500'
                    }`}
                    title={item.prompt}
                  >
                    <img
                      src={item.imageDataUrl}
                      alt={item.prompt}
                      className="w-full h-full object-cover"
                    />
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
