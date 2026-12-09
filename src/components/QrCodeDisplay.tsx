import { useMemo } from 'react';
import QRCode from 'qrcode';

interface QrCodeDisplayProps {
  value: string;
  label?: string;
  size?: number;
  fallbackMessage?: string;
}

const QUIET_ZONE_MODULES = 4;

type QrCreateFn = (
  text: string,
  options?: { errorCorrectionLevel?: 'L' | 'M' | 'Q' | 'H' }
) => { modules: { size: number; get: (row: number, col: number) => number } };

function resolveQrCreate(): QrCreateFn | null {
  const mod = QRCode as unknown as {
    create?: QrCreateFn;
    default?: { create?: QrCreateFn };
  };
  if (typeof mod?.create === 'function') return mod.create;
  if (typeof mod?.default?.create === 'function') return mod.default.create;
  return null;
}

function buildQrSvgModel(
  value: string
): { viewBoxSize: number; pathData: string } | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const createFn = resolveQrCreate();
  if (!createFn) return null;

  try {
    const qr = createFn(trimmed, { errorCorrectionLevel: 'M' });
    const count = qr.modules.size;
    if (!count || count <= 0) return null;

    const parts: string[] = [];
    for (let row = 0; row < count; row += 1) {
      let col = 0;
      while (col < count) {
        if (qr.modules.get(row, col)) {
          const runStart = col;
          while (col < count && qr.modules.get(row, col)) {
            col += 1;
          }
          const runLen = col - runStart;
          const x = runStart + QUIET_ZONE_MODULES;
          const y = row + QUIET_ZONE_MODULES;
          // Slight vertical bleed prevents hairline sub-pixel seams on fractional DPR displays
          parts.push(`M${x},${y}h${runLen}v1.02h-${runLen}z`);
        } else {
          col += 1;
        }
      }
    }

    return {
      viewBoxSize: count + QUIET_ZONE_MODULES * 2,
      pathData: parts.join(''),
    };
  } catch {
    return null;
  }
}

export function QrCodeDisplay({
  value,
  label = 'Scannable QR code',
  size = 200,
  fallbackMessage = 'Unable to render QR code. Please refresh and try again.',
}: QrCodeDisplayProps) {
  const svgModel = useMemo(() => buildQrSvgModel(value), [value]);

  if (!svgModel) {
    return (
      <div
        role="alert"
        className="w-[196px] h-[196px] mx-auto flex items-center justify-center rounded-md bg-neutral-900 border border-neutral-800 p-4 text-center text-xs text-neutral-400"
      >
        {fallbackMessage}
      </div>
    );
  }

  return (
    <div className="inline-flex items-center justify-center bg-white rounded-md p-2 shadow-xs">
      <svg
        role="img"
        aria-label={label}
        width={size}
        height={size}
        viewBox={`0 0 ${svgModel.viewBoxSize} ${svgModel.viewBoxSize}`}
        className="block"
      >
        <rect
          width={svgModel.viewBoxSize}
          height={svgModel.viewBoxSize}
          fill="#FFFFFF"
        />
        <path d={svgModel.pathData} fill="#000000" />
      </svg>
    </div>
  );
}
