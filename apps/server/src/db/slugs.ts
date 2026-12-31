/** The readable part of an address: `Résumé 2026` becomes `resume-2026`. Empty when nothing of the name can be in one. */
export const slugPart = (name: string, maxLength: number): string =>
  name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-/, "")
    .slice(0, maxLength)
    .replace(/-$/, "");
