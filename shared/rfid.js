/**
 * The RFID card number.
 *
 * The client and the server both use this file, so they always agree on what
 * a card number looks like.
 *
 * A card number is what the reader prints: a short code made of letters and
 * digits. The shape of the code depends on the reader (8 hex characters for
 * an EM4100 card, 10 for a MIFARE, sometimes a plain number), so the rules
 * here are loose on purpose. The database is the one that stops the same card
 * from being used twice.
 */

/** A card number is 4 to 32 letters or digits. */
const CARD_RE = /^[A-Z0-9]{4,32}$/;

/**
 * Tidies up what the reader gave us.
 * Upper case, no spaces, no "0x" in front. Empty when nothing is left.
 */
export function cleanCardNumber(value) {
  if (typeof value !== 'string') return '';
  return value
    .trim()
    .toUpperCase()
    .replace(/^0X/, '')
    .replace(/[^A-Z0-9]/g, '');
}

/** True when the text can be used as a card number. */
export function isValidCardNumber(value) {
  return CARD_RE.test(cleanCardNumber(value));
}

/**
 * The card number to store, or an empty string when the text is not one.
 *
 * Some readers print the leading zeros of the card and some do not, so they
 * are dropped here. That way the same card gets the same number on every
 * reader.
 */
export function normalizeCardNumber(value) {
  const clean = cleanCardNumber(value);
  if (!CARD_RE.test(clean)) return '';

  const trimmed = clean.replace(/^0+/, '');
  return trimmed.length >= 4 ? trimmed : clean;
}

/**
 * Pulls the card number out of a line the reader sent.
 *
 * Readers say different things: "5A2B3C4D", "+5A2B3C4D", "Card ID: 5A2B3C4D",
 * or "Card detected: 5A2B3C4D". A labelled line is preferred, because the
 * ESP32 also prints boot logs, joystick lines and HTTP results on the same
 * serial port, and those must never be mistaken for a card.
 */
export function extractCardNumber(line) {
  if (typeof line !== 'string') return '';

  const text = line.trim();
  if (!text) return '';

  // "Card detected: 5A2B3C4D", "Card ID=5A2B3C4D", "UID: 5A2B3C4D"
  const labelled = text.match(/\b(?:card|uid|tag|badge)\b.*?([0-9A-F]{4,})\s*$/i);
  if (labelled) return normalizeCardNumber(labelled[1]);

  // A reader that prints nothing but the number (possibly with a + in front)
  const bare = text.match(/^[+\s]*([0-9A-F]{4,})[+\s]*$/i);
  if (bare) return normalizeCardNumber(bare[1]);

  return '';
}
