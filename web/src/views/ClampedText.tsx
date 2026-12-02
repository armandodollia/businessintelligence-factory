import { useState } from 'react';

/**
 * Long text shown as its first lines, with a button that opens the rest (a keyboard and touch control, not a
 * hover tooltip). Text shorter than `clampAt` characters is shown whole with no button.
 */
export function ClampedText({ text, clampAt, className }: { text: string; clampAt: number; className: string }) {
  const [open, setOpen] = useState(false);
  const long = text.length > clampAt;
  return (
    <div className={className}>
      <p className={long && !open ? 'clamped' : undefined}>{text}</p>
      {long && (
        <button type="button" className="link small" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? 'Show less' : 'Read all'}
        </button>
      )}
    </div>
  );
}
