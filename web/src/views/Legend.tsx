/**
 * The key to every marking, like a map's legend: each mark has its own shape, so no state is told by colour
 * alone. The shapes live in styles.css (`.mark-*`), the one home of how a marking looks.
 */
export const MARKINGS = [
  { mark: 'verified', label: 'Verified', note: 'passed review' },
  { mark: 'unverified', label: 'Unverified', note: 'ran out of review rounds' },
  { mark: 'failed', label: 'Failed', note: 'failed review or the run failed' },
  { mark: 'superseded', label: 'Superseded', note: 'replaced by a later version' },
  { mark: 'pending', label: 'Pending or running', note: 'not reviewed yet' },
  { mark: 'waiting_user', label: 'Waiting on you', note: 'needs your answer' },
  { mark: 'simulated', label: 'Simulated', note: 'a persona or stakeholder reaction, not evidence' },
  { mark: 'withheld', label: 'Withheld', note: 'hidden while research about your own people is private' },
  { mark: 'changed', label: 'Evidence changed', note: 'a cited fact or screenshot changed after it was made' },
] as const;

export function Legend() {
  return (
    <details className="legend">
      <summary>Legend</summary>
      <ul>
        {MARKINGS.map((m) => (
          <li key={m.mark}>
            <span className={`mark mark-${m.mark}`} aria-hidden="true" />
            <span>
              <b>{m.label}</b> <span className="legend-note">{m.note}</span>
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}
