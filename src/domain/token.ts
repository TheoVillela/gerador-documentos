/**
 * Token secreto do link do pedido.
 * - 32 bytes aleatórios (256 bits): impossível de adivinhar por força bruta.
 * - Vai para a pessoa em base64url (seguro em URL, sem padding: 43 caracteres).
 * - No banco fica só o SHA-256 (hex). Se o banco vazar, os links continuam seguros.
 * Usa só Web Crypto, que existe no Workers e no Node.
 */

export const TOKEN_BYTES = 32;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export function generateToken(): string {
  const bytes = new Uint8Array(TOKEN_BYTES);
  crypto.getRandomValues(bytes);
  return toBase64Url(bytes);
}

/** Checagem barata de formato, antes de calcular hash ou ir ao banco. */
export function isValidTokenFormat(token: string): boolean {
  return TOKEN_PATTERN.test(token);
}

export async function hashToken(token: string): Promise<string> {
  if (!isValidTokenFormat(token)) throw new TypeError('Invalid token format');
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return toHex(new Uint8Array(digest));
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}
