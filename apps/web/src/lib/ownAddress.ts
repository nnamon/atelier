const listed = globalThis.document?.querySelector<HTMLMetaElement>('meta[name="atelier-addresses"]')?.content;
/** What links to this Atelier can start with: it can have several addresses, such as one at home and one in a tailnet. */
export const ownAddresses = listed?.split(" ") ?? [];

/**
 * The path to what an address leads to in this Atelier, or null if it leads elsewhere. Not every device can reach every
 * address, so links and pictures come from the one that is open here.
 */
export function pathHere(address: string): string | null {
  const own = ownAddresses.find((it) => address.slice(0, it.length + 1).toLowerCase() === `${it}/`);
  const path = own ? address.slice(own.length) : "";
  return /^\/(?:[aps]|blob)\/./.test(path) ? path : null;
}
