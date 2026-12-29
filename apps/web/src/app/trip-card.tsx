import { useRef, useState } from "react";
import { type Trip, tripAsText, tripContext, tripSummary } from "../trips";

interface TripCardProps {
  trips: Trip[];
  active: Trip | null;
  /** False when this browser can't store trips at all. */
  available: boolean;
  onPick: (trip: Trip | null) => void;
  onNew: () => void;
  onEdit: (trip: Trip) => void;
}

/** Picks the trip whose activity and elevation go in front of each question. */
export function TripCard(props: TripCardProps) {
  const { trips, active, available, onPick, onNew, onEdit } = props;
  const [copyStatus, setCopyStatus] = useState("");
  // Shown only when the clipboard is refused, to copy by hand
  const [manualCopy, setManualCopy] = useState("");
  const manualRef = useRef<HTMLTextAreaElement>(null);

  async function copy(trip: Trip) {
    const text = tripAsText(trip);
    try {
      await navigator.clipboard.writeText(text);
      setManualCopy("");
      setCopyStatus("Trip copied.");
    } catch {
      setManualCopy(text);
      setCopyStatus("Select the text below and copy it.");
    }
  }

  function pick(id: string) {
    setCopyStatus("");
    setManualCopy("");
    onPick(trips.find((t) => t.id === id) ?? null);
  }

  return (
    <section className="card" aria-labelledby="trip">
      <h2 id="trip">Trip</h2>
      {!available ? (
        <p className="hint">
          This browser won't store trips. Everything else still works.
        </p>
      ) : trips.length === 0 ? (
        <>
          <p className="hint">
            Optional. Save a trip before you go, and its activity and elevation
            are added to your questions.
          </p>
          <button type="button" onClick={onNew}>
            Add a trip
          </button>
        </>
      ) : (
        <>
          <select
            aria-labelledby="trip"
            value={active?.id ?? ""}
            onChange={(e) => pick(e.target.value)}
          >
            <option value="">No trip</option>
            {trips.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
          {active && (
            <>
              <p className="hint">{tripSummary(active)}</p>
              <p className="hint">
                Adds "{tripContext(active)}:" to your question.
              </p>
              {active.notes && (
                <details>
                  <summary>Route notes</summary>
                  <p className="notes">{active.notes}</p>
                </details>
              )}
              <div className="row">
                <button type="button" onClick={() => onEdit(active)}>
                  Edit trip
                </button>
                <button type="button" onClick={() => copy(active)}>
                  Copy as text
                </button>
              </div>
            </>
          )}
          {copyStatus && (
            <p className="hint" role="status">
              {copyStatus}
            </p>
          )}
          {manualCopy && (
            <textarea
              ref={manualRef}
              readOnly
              rows={5}
              aria-label="Trip as text"
              value={manualCopy}
              onFocus={() => manualRef.current?.select()}
            />
          )}
          <button type="button" className="link" onClick={onNew}>
            Add another trip
          </button>
        </>
      )}
    </section>
  );
}
