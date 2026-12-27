import { useEffect, useState } from 'react';
import { Image as ImageIcon } from 'lucide-react';

/** Evidence Studio images attached to one return, shown in the Queue's return details. */
interface Thumb {
  id: string;
  url: string;
  prompt: string;
  createdAt: string;
  createdBy: string;
}

export function EvidenceImagesStrip({ requestId, authToken }: { requestId: string; authToken: string | null }) {
  const [thumbs, setThumbs] = useState<Thumb[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!authToken || !requestId) return;
    let cancelled = false;
    const made: string[] = [];
    setThumbs([]);
    setLoading(true);
    void (async () => {
      const headers = { Authorization: `Bearer ${authToken}` };
      const res = await fetch(`/api/evidence-images?requestId=${encodeURIComponent(requestId)}&limit=24`, { headers }).catch(() => null);
      const j = res?.ok
        ? ((await res.json().catch(() => ({}))) as { images?: Array<{ id: string; prompt: string; createdAt: string; createdBy: string }> })
        : {};
      const out: Thumb[] = [];
      for (const m of j.images ?? []) {
        if (cancelled) break;
        const f = await fetch(`/api/evidence-images/${encodeURIComponent(m.id)}/file`, { headers }).catch(() => null);
        if (!f?.ok) continue;
        const url = URL.createObjectURL(await f.blob());
        made.push(url);
        out.push({ id: m.id, url, prompt: m.prompt, createdAt: m.createdAt, createdBy: m.createdBy });
      }
      if (!cancelled) {
        setThumbs(out);
        setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
      for (const u of made) URL.revokeObjectURL(u);
    };
  }, [requestId, authToken]);

  if (!loading && thumbs.length === 0) return null;

  return (
    <div className="px-5 pt-4 space-y-2">
      <div className="flex items-center gap-2">
        <ImageIcon size={14} className="text-neutral-400" aria-hidden="true" />
        <h3 className="text-xs font-semibold text-white">Evidence images ({loading ? '...' : thumbs.length})</h3>
      </div>
      <div className="flex gap-2 overflow-x-auto pb-1">
        {thumbs.map((t) => (
          <a
            key={t.id}
            href={t.url}
            target="_blank"
            rel="noreferrer"
            title={`${t.prompt}\n${new Date(t.createdAt).toLocaleString()} by ${t.createdBy}`}
            className="shrink-0 w-20 h-20 rounded-md overflow-hidden border border-neutral-800 hover:border-neutral-500"
          >
            <img src={t.url} alt={t.prompt || 'Evidence image'} className="w-full h-full object-cover" />
          </a>
        ))}
      </div>
    </div>
  );
}
