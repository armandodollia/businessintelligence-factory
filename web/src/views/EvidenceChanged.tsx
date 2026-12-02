import { useState } from 'react';
import {
  actionsOf, badgeOf, chainInWords, itemName, lastAttemptText, recentlyResolved, replacedItem, replacementHref, RESOLVED_SHOWN_DAYS, resolvedLately, resolvedText, sectionHeading,
  stillHoldsLabel, taskHref,
  useEvidenceFlags,
  type EvidenceFlagsState, type FlaggedItemType, type FlagView, type InProgressAction,
} from '../logic/evidenceFlags.js';

/**
 * "Evidence changed" (design 2026-11-26-review-signals-design.md §4.5): the badge on a flagged item and
 * the panel behind it (the chain in words, the action button, "Still holds"), and the review queue's
 * section of flagged items. Behaviour lives in `logic/evidenceFlags.ts`.
 */

/** An action in progress: what it is doing and a link to its task. */
function InProgress({ wsId, text, flag }: InProgressAction & { wsId: string }) {
  return (
    <>
      <span className="tag flag">{text}</span>{' '}
      <a className="small" href={taskHref(wsId, flag)}>
        task {flag.taskId}
      </a>
    </>
  );
}

/** Every action in progress on an item, one per task (council round 13, ui/F18). */
function InProgressList({ wsId, actions }: { wsId: string; actions: InProgressAction[] }) {
  return (
    <>
      {actions.map((a, i) => (
        <span key={a.flag.id}>
          {i > 0 && ' '}
          <InProgress wsId={wsId} {...a} />
        </span>
      ))}
    </>
  );
}

/** The badge of one item: an action in progress, and the button that opens the panel of its open flags. Renders nothing for an item without a flag. */
export function EvidenceBadge({ ef, wsId, itemType, itemId }: { ef: EvidenceFlagsState; wsId: string; itemType: FlaggedItemType; itemId: string }) {
  const [open, setOpen] = useState(false);
  const flags = ef.forItem(itemType, itemId);
  const badge = badgeOf(flags);
  if (!badge) {
    // A resolution shows for as long as the review queue lists it, then nowhere.
    const lately = resolvedLately(flags);
    const resolved = lately.map(resolvedText).find((t) => t !== null);
    const replacement = replacementHref(wsId, lately);
    const replaced = replacedItem(resolvedLately(ef.flags), itemId);
    if (!resolved && !replaced) return null;
    return (
      <span className="small muted evidence-resolved">
        {resolved}
        {replacement && (
          <>
            {' '}
            <a href={replacement}>what replaced it</a>
          </>
        )}
        {resolved && replaced ? ' ' : ''}
        {replaced?.text}
      </span>
    );
  }
  // The panel is a block: it goes next to the badge, never inside it (council round 10, ui/F16).
  return (
    <>
      <span className="evidence-badge">
        <InProgressList wsId={wsId} actions={badge.queued} />
        {badge.queued.length > 0 && badge.open && ' '}
        {badge.open && (
          <button type="button" className="tag flag" aria-expanded={open} onClick={() => setOpen(!open)}>
            Evidence changed
          </button>
        )}
      </span>
      {open && badge.open && <EvidencePanel ef={ef} wsId={wsId} flags={flags} />}
    </>
  );
}

/** What changed for one flag, link by link, and whether it rests on an upload. */
function ChainLines({ flag }: { flag: FlagView }) {
  return (
    <>
      {chainInWords(flag).map((line, i) => (
        <div key={i}>{line}</div>
      ))}
      {flag.uploadDerived && <span className="tag upload">rests on material you uploaded</span>}
    </>
  );
}

/** The open flags of one item: what changed, how the last attempt at it ended, the actions and "Still holds". */
export function EvidencePanel({ ef, wsId, flags }: { ef: EvidenceFlagsState; wsId: string; flags: FlagView[] }) {
  const [reason, setReason] = useState('');
  const open = flags.filter((f) => f.status === 'open');
  if (!open.length) return null;
  const error = ef.actionError && open.some((f) => f.id === ef.actionError!.flagId) ? ef.actionError : null;
  return (
    <div className="evidence-panel card">
      {open.map((f) => (
        <div key={f.id} className="small">
          <ChainLines flag={f} />
          {lastAttemptText(f) && (
            <div className="muted">
              {lastAttemptText(f)}{' '}
              <a href={taskHref(wsId, f)}>task {f.taskId}</a>
            </div>
          )}
        </div>
      ))}
      <label className="small">
        Why (optional){' '}
        <input aria-label="reason" value={reason} onChange={(e) => setReason(e.currentTarget.value)} />
      </label>
      {/* The buttons wrap: a "Still holds" label names its fact and cause, and the panel can sit in a narrow column. */}
      <div className="row wrap">
        {actionsOf(open).map(({ key, flag, label }) => (
          <button
            key={key}
            type="button"
            className="primary"
            disabled={ef.busy !== null || error?.disabled === true}
            title={error?.disabled ? error.message : undefined}
            onClick={() => void ef.act(flag.id, reason.trim() || undefined)}
          >
            {label}
          </button>
        ))}
        {open.map((f) => (
          <button key={f.id} type="button" disabled={ef.busy !== null} onClick={() => void ef.dismiss(f.id, reason.trim() || undefined)}>
            {stillHoldsLabel(f, open)}
          </button>
        ))}
      </div>
      {error && <div className={error.disabled ? 'small muted' : 'error'}>{error.message}</div>}
    </div>
  );
}

/** The review queue's "Evidence changed" section: one row per flagged item, newest first. */
export function EvidenceChangedSection({ wsId }: { wsId: string }) {
  const ef = useEvidenceFlags(wsId);
  const items = ef.flaggedItems();
  const resolved = recentlyResolved(ef.flags);
  if (ef.error && !ef.flags.length) {
    return (
      <section className="evidence-changed">
        <p className="error small">Could not load the evidence-changed flags: {ef.error}</p>
      </section>
    );
  }
  if (!items.length && !resolved.length) return null;
  const heading = sectionHeading(items.length);
  return (
    <section className="evidence-changed">
      <h2>{heading.title}</h2>
      <p className="muted small">{heading.note}</p>
      {items.map((flags) => {
        const first = flags[0]!;
        const badge = badgeOf(flags);
        return (
          <div key={first.itemId} className="card">
            <div>
              <span className="tag">{first.itemType}</span> <b>{itemName(first)}</b>{' '}
              {badge && <InProgressList wsId={wsId} actions={badge.queued} />}
            </div>
            {/* A queued flag says what changed too; its buttons come back only when it is open again (council round 14, ui/F20). */}
            {flags
              .filter((f) => f.status === 'queued')
              .map((f) => (
                <div key={f.id} className="small evidence-queued">
                  <ChainLines flag={f} />
                </div>
              ))}
            <EvidencePanel ef={ef} wsId={wsId} flags={flags} />
          </div>
        );
      })}
      {resolved.length > 0 && <ResolvedList resolved={resolved} />}
    </section>
  );
}

/** Flags resolved lately, one row per item: what it was and how it ended (`recentlyResolved`). */
function ResolvedList({ resolved }: { resolved: Array<{ flag: FlagView; text: string }> }) {
  return (
    <details open>
      <summary className="small">Resolved in the last {RESOLVED_SHOWN_DAYS} days ({resolved.length})</summary>
      <ul className="small">
        {resolved.map(({ flag, text }) => (
          <li key={flag.itemId}>
            <span className="tag">{flag.itemType}</span> <b>{itemName(flag)}</b> <span className="muted">{text}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}
