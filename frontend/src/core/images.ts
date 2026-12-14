import { createId } from './tree';
import type { ImageAttachment } from './types';

export const MAX_IMAGES_PER_MESSAGE = 4;
const MAX_IMAGE_DIMENSION = 1536;
const JPEG_QUALITY = 0.85;

function readFileAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Failed to read image as data URL'));
      }
    };
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read image'));
    reader.readAsDataURL(file);
  });
}

function loadImageElement(src: string, timeoutMs: number = 3000): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const timer = setTimeout(() => {
      img.onload = null;
      img.onerror = null;
      reject(new Error('Timed out decoding image'));
    }, timeoutMs);
    img.onload = () => {
      clearTimeout(timer);
      resolve(img);
    };
    img.onerror = () => {
      clearTimeout(timer);
      reject(new Error('Failed to decode image'));
    };
    img.src = src;
  });
}

/**
 * Reads an uploaded/pasted image File or Blob and returns a normalized ImageAttachment.
 * Downscales large screenshots/photos to <=1536px on the longest edge so vision prefill
 * stays fast on GB10 and localStorage remains well within browser quota.
 */
export async function processImageFile(file: File): Promise<ImageAttachment> {
  const rawDataUrl = await readFileAsDataUrl(file);
  const name = file.name || `image-${Date.now().toString(36)}.png`;
  const mimeType = file.type && file.type.startsWith('image/') ? file.type : 'image/png';

  const isJsdom = typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent);
  // In non-browser / jsdom test environments, canvas/Image decoding does not run; keep original data URL.
  if (typeof document === 'undefined' || typeof Image === 'undefined' || isJsdom) {
    return {
      id: createId('img'),
      name,
      mimeType,
      dataUrl: rawDataUrl,
    };
  }

  try {
    const img = await loadImageElement(rawDataUrl);
    const origW = img.naturalWidth || img.width;
    const origH = img.naturalHeight || img.height;
    if (!origW || !origH) {
      return { id: createId('img'), name, mimeType, dataUrl: rawDataUrl };
    }

    const longest = Math.max(origW, origH);
    const needsResize = longest > MAX_IMAGE_DIMENSION;
    const isLargeRaw = rawDataUrl.length > 600_000;

    if (!needsResize && !isLargeRaw) {
      return {
        id: createId('img'),
        name,
        mimeType,
        dataUrl: rawDataUrl,
        width: origW,
        height: origH,
      };
    }

    const scale = needsResize ? MAX_IMAGE_DIMENSION / longest : 1;
    const targetW = Math.max(1, Math.round(origW * scale));
    const targetH = Math.max(1, Math.round(origH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return {
        id: createId('img'),
        name,
        mimeType,
        dataUrl: rawDataUrl,
        width: origW,
        height: origH,
      };
    }

    ctx.drawImage(img, 0, 0, targetW, targetH);
    const outMime = mimeType === 'image/png' && !isLargeRaw ? 'image/png' : 'image/jpeg';
    const compressedUrl =
      outMime === 'image/jpeg'
        ? canvas.toDataURL('image/jpeg', JPEG_QUALITY)
        : canvas.toDataURL('image/png');

    return {
      id: createId('img'),
      name,
      mimeType: outMime,
      dataUrl: compressedUrl.length < rawDataUrl.length || needsResize ? compressedUrl : rawDataUrl,
      width: targetW,
      height: targetH,
    };
  } catch {
    return {
      id: createId('img'),
      name,
      mimeType,
      dataUrl: rawDataUrl,
    };
  }
}

const IMAGE_EXT_REGEX = /\.(png|jpe?g|gif|webp|bmp|svg|avif)$/i;

export function isImageFile(file: File): boolean {
  if (file.type && file.type.startsWith('image/')) {
    return true;
  }
  return Boolean(file.name && IMAGE_EXT_REGEX.test(file.name));
}

export function extractImageFilesFromDataTransfer(dt: DataTransfer | null | undefined): File[] {
  if (!dt) return [];
  const files: File[] = [];
  if (dt.items && dt.items.length > 0) {
    for (const item of Array.from(dt.items)) {
      if (item.kind === 'file') {
        const f = item.getAsFile();
        if (f && isImageFile(f)) {
          files.push(f);
        }
      }
    }
  }
  if (files.length === 0 && dt.files && dt.files.length > 0) {
    for (const f of Array.from(dt.files)) {
      if (isImageFile(f)) {
        files.push(f);
      }
    }
  }
  return files;
}
