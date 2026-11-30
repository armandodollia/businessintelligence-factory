/**
 * The characters a fence strip removes (`knowledge/trust.ts` `stripFences`): invisible format characters and angle
 * brackets (fence runs are runs of three or more). One source for the strip and for the redaction, which matches a
 * secret even when these characters are interleaved in it (`store/redact.ts`; review signals council round 10,
 * privacy/F15), so a strip after the redaction can never put a secret back together. A leaf module.
 */

/** Invisible format characters (zero-width, bidi controls, soft hyphen, BOM, specials), as a character class body. */
export const INVISIBLE_CLASS = '­؜᠎​-‏‪-‮⁠-⁤⁦-⁯﻿￹-￻';
/** Unicode tag characters (U+E0000–U+E007F) as their UTF-16 surrogate pairs, as a regex source. */
export const INVISIBLE_TAG = '\\uDB40[\\uDC00-\\uDC7F]';
/** Opening and closing angle brackets, with their fullwidth and small-form lookalikes, as character class bodies. */
export const OPEN_BRACKETS = '<＜﹤';
export const CLOSE_BRACKETS = '>＞﹥';
