import { WITHHELD_TEXT } from '../logic/stakeholders.js';

/** Research about the owner's own stakeholders, held back until the question round is answered: marked, never shown. */
export function Withheld() {
  return <span className="withheld">{WITHHELD_TEXT}</span>;
}
