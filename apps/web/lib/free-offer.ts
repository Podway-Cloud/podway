import { EARLY_ACCESS_FREE_SIZE, POD_TIERS } from "@podway/shared/tiers";

/** The early-access free pod's size label ("Small"), from the size billing actually never charges for
 * (shared/tiers.ts earlyAccessFreeGb → control-plane billing.ts freePodId). */
export const FREE_SIZE_LABEL = POD_TIERS[EARLY_ACCESS_FREE_SIZE].label;

/** The free offer, said ONE way everywhere (owner, 2026-11-23): the home page, Terms §8, the docs billing
 * page, /business, /agent-computer, the offer banners, /start and the FAQs. Never "for life", never another
 * size. test/free-offer-wording.test.ts fails if a page drifts. */
export const FREE_OFFER = `During early access, one ${FREE_SIZE_LABEL} pod is free.`;

/** The same offer as a fragment for headlines, CTAs and meta descriptions: same size, same duration. */
export const FREE_OFFER_SHORT = `One ${FREE_SIZE_LABEL} pod free during early access`;
