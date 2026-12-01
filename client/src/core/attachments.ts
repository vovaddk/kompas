export const MAX_BYTES = 8 * 1024 * 1024;
export const ACCEPT = 'image/webp,image/jpeg,image/png,application/pdf';

export function checkFile(f: File): string | null {
  if (!ACCEPT.split(',').includes(f.type)) return 'Дозволено WebP, JPEG, PNG або PDF.';
  if (f.size > MAX_BYTES) return `Файл ${(f.size / 1048576).toFixed(1)} МБ завеликий: щонайбільше 8 МБ.`;
  return null;
}

/**
 * Стиснення зображення на пристрої. Викликається лише з дозволу користувача й лише для фото:
 * документи (PDF) не змінюються ніколи, бо мають юридичне значення.
 */
export async function compressImage(f: File, maxSide = 1280, quality = 0.7): Promise<Blob | null> {
  if (!f.type.startsWith('image/')) return null;
  const bmp = await createImageBitmap(f);
  const k = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k);
  c.height = Math.round(bmp.height * k);
  c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close();
  const to = (type: string) => new Promise<Blob | null>((r) => c.toBlob(r, type, quality));
  // Браузер без WebP-кодувальника повертає PNG: тоді беремо JPEG.
  let out = await to('image/webp');
  if (out?.type !== 'image/webp') out = await to('image/jpeg');
  return out && out.size < f.size ? out : null;
}

export const kb = (n: number) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} МБ` : `${Math.max(1, Math.round(n / 1024))} КБ`);
