/** Pasted text travels as a file with this type, so the phone shows it instead of saving it. */
export const NOTE_TYPE = 'text/x-bitstream-note';

/** The address to offer as "Open link": only when the whole note is a web address. */
export function noteLink(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;
  try {
    const url = new URL(trimmed);
    // Never javascript:, data: and the like: the note comes from whatever was on screen.
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}
