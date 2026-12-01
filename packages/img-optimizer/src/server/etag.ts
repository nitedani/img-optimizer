// The quoted tags of an If-None-Match list, which may hold commas, weak or not.
const ENTITY_TAGS = /(?:^|,)\s*(?:W\/)?("[^"]*")(?=\s*(?:,|$))/g;
// An etag a browser's tag may hold: not empty, no wildcard, no control character.
const SOURCE_ETAG = /^[^*\x00-\x1f\x7f]+$/;

const entityTags = (ifNoneMatch = '') =>
  Array.from(ifNoneMatch.matchAll(ENTITY_TAGS), match => match[1]);

/** The tag of one variant: its source's etag, then the variant's name. */
export const variantTag = (etag: string, variant: string) =>
  `"${etag}-${variant}"`;

/** Whether the browser's If-None-Match holds `tag`, or is `*`. */
export const browserHas = (ifNoneMatch: string | undefined, tag: string) =>
  ifNoneMatch?.trim() === '*' || entityTags(ifNoneMatch).includes(tag);

/** The source etag in a tag the browser kept of this variant, if any. */
export const browserEtag = (
  ifNoneMatch: string | undefined,
  variant: string
) => {
  const suffix = variantTag('', variant).slice(1);
  return entityTags(ifNoneMatch)
    .filter(tag => tag.endsWith(suffix))
    .map(tag => tag.slice(1, -suffix.length))
    .find(etag => SOURCE_ETAG.test(etag));
};
