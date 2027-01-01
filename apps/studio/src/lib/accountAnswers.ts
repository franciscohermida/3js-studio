// What an account service's answers mean to the page (account.ts, docs/embedding.md). No page and no Vue in it, so Node can run it.

/** Who is signed in, or where to. */
export type Account = { signedIn: true; name: string; picture?: string; scenes: string; signOut: string } | { signedIn: false; signIn: string };

/** An address the service gives, whole: `https:`, or a path of this site. Null for any other. */
export function addressOf(given: unknown, page: string): string | null {
  if (typeof given !== "string" || !given) return null;
  try {
    const address = new URL(given, page);
    if (address.protocol === "https:") return address.href;
    return given.startsWith("/") && address.origin === new URL(page).origin ? address.href : null;
  } catch {
    return null;
  }
}

/** The answer to `/me`; null when it is anything but the two there are: there is no account service. */
export function accountOf(status: number, body: unknown, page: string): Account | null {
  const said = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  if (status === 401) {
    const signIn = addressOf(said.signIn, page);
    return signIn ? { signedIn: false, signIn } : null;
  }
  const [scenes, signOut] = [addressOf(said.scenes, page), addressOf(said.signOut, page)];
  if (status !== 200 || typeof said.name !== "string" || !scenes || !signOut) return null;
  const picture = addressOf(said.picture, page);
  return { signedIn: true, name: said.name, ...(picture && { picture }), scenes, signOut };
}

/** The address with where to come back to: this page's path and hash. */
export function withReturn(address: string, page: { pathname: string; hash: string }): string {
  const to = new URL(address);
  to.searchParams.set("returnUrl", page.pathname + page.hash);
  return to.href;
}

/** What a refusal says, as it is; or that the service couldn't be reached, for an answer that isn't one of its own. */
export function refusalOf(body: unknown): string {
  const message = (body as { message?: unknown } | null)?.message;
  return typeof message === "string" && message ? message : "Your scenes couldn't be reached. Try again in a moment.";
}
