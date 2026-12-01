/**
 * The locator mark of a passage transcribed by a model (two-pass OCR, `ocr/worker.ts`): `page N (ocr)`, `image (ocr)`.
 * A transcription is of its own copy's file, so it is served only as that copy is (`chunkTextServed`).
 */
export const OCR_LOCATOR_MARK = '(ocr)';

/** The locator of a transcribed passage of `base` (`page 3`, `image`). */
export const ocrLocator = (base: string): string => `${base} ${OCR_LOCATOR_MARK}`;

/** Whether a passage's locator marks it as transcribed. */
export const isOcrLocator = (locator: string | undefined): boolean => locator?.endsWith(OCR_LOCATOR_MARK) === true;
