/**
 * The Plottr image reader (#290): a `data:` URL's base64 bytes and the format those bytes really state, so a declared
 * MIME type the bytes contradict is marked mislabeled rather than trusted. Pure and DOM-free.
 */

export function decodeBase64(value: string): Uint8Array | undefined {
  try {
    const binary = atob(value);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return bytes;
  } catch {
    return undefined;
  }
}

/** The image's bytes and the MIME type its own signature states, with whether that contradicts the declared type. */
export function sniff(bytes: Uint8Array, declared: string): { mime: string; mislabeled: boolean } {
  const png = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8;
  const webp = bytes.length > 11 && String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF' && String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP';
  const gif = bytes.length > 5 && String.fromCharCode(...bytes.slice(0, 3)) === 'GIF';
  const mime = png ? 'image/png' : jpeg ? 'image/jpeg' : webp ? 'image/webp' : gif ? 'image/gif' : 'application/octet-stream';
  return { mime, mislabeled: mime !== declared && (png || jpeg || webp || gif) };
}

