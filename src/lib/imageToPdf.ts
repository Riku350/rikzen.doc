import { stripExtension } from '../types/vault.ts';

function asciiBytes(text: string): Uint8Array {
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) {
    bytes[i] = text.charCodeAt(i) & 0xff;
  }
  return bytes;
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

async function decodeImageAndPrepareJpeg(blob: Blob): Promise<{
  jpegBytes: Uint8Array;
  width: number;
  height: number;
}> {
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not decode image for PDF export.'));
      el.src = url;
    });

    const width = img.naturalWidth || img.width;
    const height = img.naturalHeight || img.height;
    if (!width || !height) {
      throw new Error('Image dimensions could not be determined.');
    }

    // Re-encode through canvas to guarantee baseline DCT JPEG (compatible with all PDF viewers,
    // including progressive JPEGs, PNG transparency flattened cleanly onto white, and WEBP).
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Canvas 2D context is unavailable in this browser.');
    }
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);

    const jpegBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (b) => {
          if (b && b.size > 0) resolve(b);
          else reject(new Error('Failed to encode image for PDF conversion.'));
        },
        'image/jpeg',
        0.94
      );
    });

    const jpegBytes = new Uint8Array(await jpegBlob.arrayBuffer());
    return { jpegBytes, width, height };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Builds a standards-compliant single-page PDF 1.4 binary embedding the image cleanly.
 * Used ONLY when the user explicitly clicks "Convert Image to PDF".
 * Never used for normal document downloads.
 */
export async function buildPdfFromImageBlob(imageBlob: Blob): Promise<Blob> {
  const { jpegBytes, width, height } = await decodeImageAndPrepareJpeg(imageBlob);

  // Scale page to clean A4-proportioned bounds (595.28 x 841.89 pt) while preserving exact aspect ratio
  const isLandscape = width > height;
  const maxPageW = isLandscape ? 841.89 : 595.28;
  const maxPageH = isLandscape ? 595.28 : 841.89;
  const margin = 24;
  const availW = maxPageW - margin * 2;
  const availH = maxPageH - margin * 2;
  const scale = Math.min(availW / width, availH / height);
  const drawW = Number((width * scale).toFixed(2));
  const drawH = Number((height * scale).toFixed(2));
  const drawX = Number(((maxPageW - drawW) / 2).toFixed(2));
  const drawY = Number(((maxPageH - drawH) / 2).toFixed(2));

  const contentStream = `q\n${drawW} 0 0 ${drawH} ${drawX} ${drawY} cm\n/Im0 Do\nQ\n`;
  const contentBytes = asciiBytes(contentStream);

  const header = asciiBytes('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');

  const obj1 = asciiBytes('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  const obj2 = asciiBytes('2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n');
  const obj3 = asciiBytes(
    `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${maxPageW.toFixed(2)} ${maxPageH.toFixed(2)}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>\nendobj\n`
  );
  const obj4Head = asciiBytes(
    `4 0 obj\n<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpegBytes.length} >>\nstream\n`
  );
  const obj4Tail = asciiBytes('\nendstream\nendobj\n');
  const obj4 = concatBytes([obj4Head, jpegBytes, obj4Tail]);

  const obj5Head = asciiBytes(`5 0 obj\n<< /Length ${contentBytes.length} >>\nstream\n`);
  const obj5Tail = asciiBytes('endstream\nendobj\n');
  const obj5 = concatBytes([obj5Head, contentBytes, obj5Tail]);

  const objects = [obj1, obj2, obj3, obj4, obj5];
  const offsets: number[] = [];
  let cursor = header.length;
  for (const obj of objects) {
    offsets.push(cursor);
    cursor += obj.length;
  }

  const xrefLines = [
    `xref\n0 ${objects.length + 1}\n`,
    '0000000000 65535 f \n',
    ...offsets.map((off) => `${String(off).padStart(10, '0')} 00000 n \n`),
  ];
  const xrefBytes = asciiBytes(xrefLines.join(''));
  const trailerBytes = asciiBytes(
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${cursor}\n%%EOF\n`
  );

  const pdfBytes = concatBytes([header, ...objects, xrefBytes, trailerBytes]);
  return new Blob([pdfBytes.buffer as ArrayBuffer], { type: 'application/pdf' });
}

export async function convertSignedImageUrlToPdfAndDownload(
  signedInlineUrl: string,
  documentTitle: string
): Promise<void> {
  const res = await fetch(signedInlineUrl, { cache: 'no-store' });
  if (!res.ok) {
    throw new Error('Could not load the original image for PDF conversion.');
  }
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  if (!contentType.startsWith('image/')) {
    throw new Error('Only image files (JPG, JPEG, PNG, WEBP) can be converted to PDF.');
  }
  const imageBlob = await res.blob();
  if (imageBlob.size === 0) {
    throw new Error('Original image appears empty.');
  }

  const pdfBlob = await buildPdfFromImageBlob(imageBlob);
  const cleanBase =
    stripExtension(documentTitle)
      .replace(/[\r\n"/\\<>:*?|]/g, '_')
      .trim()
      .slice(0, 160) || 'document';
  const pdfFilename = `${cleanBase}.pdf`;

  const objectUrl = URL.createObjectURL(pdfBlob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = pdfFilename;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 15_000);
}
