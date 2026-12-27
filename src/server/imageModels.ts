// Which Gemini image model draws an image. Low-cost by default:
// - 1K in a standard shape: the low-cost model (GEMINI_IMAGE_MODEL). It only makes 1K images.
// - 2K, 4K, or the extra-wide / extra-tall shapes (1:4, 4:1, 1:8, 8:1): a larger model that supports
//   them (GEMINI_IMAGE_MODEL_HD). It costs more per image.
export const IMAGE_MODEL = (process.env.GEMINI_IMAGE_MODEL ?? '').trim() || 'gemini-3.1-flash-lite-image';
export const IMAGE_MODEL_HD = (process.env.GEMINI_IMAGE_MODEL_HD ?? '').trim() || 'gemini-3.1-flash-image';

const LOW_COST_IMAGE_RATIOS = new Set(['1:1', '3:2', '2:3', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9']);

export function pickImageModel(imageSize: string, aspectRatio: string): string {
  return imageSize === '1K' && LOW_COST_IMAGE_RATIOS.has(aspectRatio) ? IMAGE_MODEL : IMAGE_MODEL_HD;
}
