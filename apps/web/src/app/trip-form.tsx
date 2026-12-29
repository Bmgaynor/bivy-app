import { type FormEvent, type ReactNode, useState } from "react";
import {
  ACTIVITIES,
  draftFromTrip,
  EMPTY_DRAFT,
  parseTripDraft,
  type Trip,
  type TripDraft,
  type TripErrors,
} from "../trips";

interface FieldProps {
  id: string;
  label: string;
  error?: string;
  children: ReactNode;
}

function Field({ id, label, error, children }: FieldProps) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children}
      {error && (
        <p className="error" id={`${id}-error`}>
          {error}
        </p>
      )}
    </div>
  );
}

interface TripFormProps {
  /** Null for a new trip. */
  trip: Trip | null;
  /** Rejects when the phone won't store it. */
  onSave: (trip: Trip) => Promise<void>;
  onDelete: (trip: Trip) => Promise<void>;
  onCancel: () => void;
}

export function TripForm({ trip, onSave, onDelete, onCancel }: TripFormProps) {
  const [draft, setDraft] = useState<TripDraft>(
    trip ? draftFromTrip(trip) : EMPTY_DRAFT,
  );
  const [errors, setErrors] = useState<TripErrors>({});
  const [failure, setFailure] = useState("");
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  /** Props shared by every text-like field. */
  function field(name: keyof TripDraft) {
    const id = `trip-${name}`;
    return {
      id,
      value: draft[name],
      onChange: (e: { target: { value: string } }) => {
        setDraft({ ...draft, [name]: e.target.value });
        setErrors({ ...errors, [name]: undefined });
      },
      "aria-invalid": errors[name] ? true : undefined,
      "aria-describedby": errors[name] ? `${id}-error` : undefined,
    };
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const result = parseTripDraft(draft, trip?.id ?? crypto.randomUUID());
    if ("errors" in result) {
      setErrors(result.errors);
      // The form is taller than a phone screen, so go to the first problem
      const first = Object.keys(EMPTY_DRAFT).find(
        (name) => name in result.errors,
      );
      document.getElementById(`trip-${first}`)?.focus();
      return;
    }
    setErrors({});
    try {
      await onSave(result.trip);
    } catch {
      setFailure("This phone wouldn't store the trip. Nothing was saved.");
    }
  }

  async function remove() {
    if (!trip) return;
    try {
      await onDelete(trip);
    } catch {
      setFailure("Couldn't delete the trip. Try again.");
    }
  }

  return (
    <form className="card" onSubmit={submit} noValidate>
      <h2>{trip ? "Edit trip" : "New trip"}</h2>
      <p className="hint">
        Saved on this phone only. Your texts include just its activity and
        elevation, and the coordinates you ask about.
      </p>

      <Field id="trip-name" label="Name" error={errors.name}>
        <input {...field("name")} autoComplete="off" />
      </Field>

      <fieldset className="field">
        <legend>Activity</legend>
        <div className="chips">
          {ACTIVITIES.map((a) => (
            <button
              type="button"
              key={a.value}
              className="chip"
              aria-pressed={draft.activity === a.value}
              onClick={() => setDraft({ ...draft, activity: a.value })}
            >
              {a.label}
            </button>
          ))}
        </div>
      </fieldset>

      <Field
        id="trip-start"
        label="Start (latitude, longitude)"
        error={errors.start}
      >
        <input
          {...field("start")}
          autoComplete="off"
          placeholder="47.6, -121.8"
        />
      </Field>
      <Field id="trip-end" label="End (optional)" error={errors.end}>
        <input
          {...field("end")}
          autoComplete="off"
          placeholder="47.65, -121.75"
        />
      </Field>

      <div className="pair">
        <Field id="trip-lowFt" label="Lowest, ft" error={errors.lowFt}>
          <input
            {...field("lowFt")}
            autoComplete="off"
            inputMode="numeric"
            placeholder="5000"
          />
        </Field>
        <Field id="trip-highFt" label="Highest, ft" error={errors.highFt}>
          <input
            {...field("highFt")}
            autoComplete="off"
            inputMode="numeric"
            placeholder="8000"
          />
        </Field>
        <Field id="trip-startDate" label="First day" error={errors.startDate}>
          <input {...field("startDate")} type="date" />
        </Field>
        <Field id="trip-endDate" label="Last day" error={errors.endDate}>
          <input {...field("endDate")} type="date" />
        </Field>
      </div>

      <Field id="trip-notes" label="Route notes (never sent)">
        <textarea {...field("notes")} rows={4} />
      </Field>

      {failure && (
        <p className="error" role="alert">
          {failure}
        </p>
      )}
      <div className="row">
        <button type="submit" className="primary">
          Save trip
        </button>
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
      </div>
      {trip &&
        (confirmingDelete ? (
          <div className="row">
            <button type="button" className="danger" onClick={remove}>
              Yes, delete
            </button>
            <button type="button" onClick={() => setConfirmingDelete(false)}>
              Keep it
            </button>
          </div>
        ) : (
          <button
            type="button"
            className="link danger"
            onClick={() => setConfirmingDelete(true)}
          >
            Delete trip
          </button>
        ))}
    </form>
  );
}
