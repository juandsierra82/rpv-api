/**
 * Stored files are saved as paths like `/files/bylaws/rules.pdf` (served by the API at /files,
 * behind sign-in). Clients get them as full URLs on the API's public address; other values
 * (external https:// links) are returned unchanged.
 */
export function fileUrl(value: string, apiUrl: string): string
export function fileUrl(value: string | null, apiUrl: string): string | null
export function fileUrl(value: string | null, apiUrl: string): string | null {
  if (value === null) return null
  return value.startsWith('/') ? new URL(value, apiUrl).href : value
}
