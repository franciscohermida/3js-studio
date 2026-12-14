// Whether a request may act for this site: a page elsewhere doesn't get to drive it through a visitor's browser. A tool
// with no Origin (an agent, curl) passes: this holds off browsers, and limits per address hold off the rest.
export function sameSite(origin: string | undefined | null, url: string): boolean {
  if (!origin) return true;
  try {
    return new URL(origin).host === new URL(url).host;
  } catch {
    // "null", from a sandboxed frame or a file.
    return false;
  }
}
