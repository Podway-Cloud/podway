/** Where a catalog card goes: the create screen, or (signed out, `publicRef` set) its public twin with the ref. */
export const launchHref = (name: string, publicRef?: string): string =>
  publicRef != null
    ? `/start?app=${encodeURIComponent(name)}${publicRef ? `&ref=${encodeURIComponent(publicRef)}` : ""}`
    : `/dashboard/pods/new?env=${encodeURIComponent(name)}`;
