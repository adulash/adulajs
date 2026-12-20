/**
 * Tag spelling (#121). People type Arabic tags with harakat and tatweel, Latin tags in any
 * case, and hamza on alef or without it; all of these name one tag.
 *
 * `tagName` is what a tag shows: NFC, without Arabic nonspacing marks (harakat, superscript
 * alef, Quranic marks) and tatweel, spaces collapsed. `tagKey` is what tags compare on:
 * the name with letter case folded and alef forms (أ إ آ ٱ) written as ا. Alef maqsura and
 * yeh (ى ي), and teh marbuta and heh (ة ه), stay distinct: they change the word.
 */
const ARABIC_MARKS = /[\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/gu
const ALEF_FORMS = /[\u0622\u0623\u0625\u0671]/gu

export function tagName(raw: string): string {
  return raw.normalize('NFC').replace(ARABIC_MARKS, '').replace(/\s+/gu, ' ').trim()
}

/**
 * Migration `1770000000060_tag_keys` stored `tags.key` with this function. Any change to
 * it needs a new migration that recomputes every key (and merges tags whose new keys
 * collide); otherwise saved tags stop matching the keys new saves and filters compute.
 */
export function tagKey(raw: string): string {
  const key = tagName(raw).toLowerCase().replace(ALEF_FORMS, '\u0627')
  // A tag saved before #121 may be only tatweel («ـ»), which the old pattern accepted; it
  // keeps its own spelling as its key so the filter still finds it. New saves refuse it.
  return key || raw.normalize('NFC').replace(/\s+/gu, ' ').trim().toLowerCase()
}
