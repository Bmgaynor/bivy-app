// Trips live in IndexedDB on this phone and are never sent anywhere. Browsers
// can clear it when space runs low, which is why a trip can be copied as text.
import { type DBSchema, openDB } from "idb";
import type { Trip } from "./trips";

interface BivyDb extends DBSchema {
  trips: { key: string; value: Trip };
}

// Opened per call: iOS can close a connection that's held while the app is in
// the background. Rejects where IndexedDB is missing or blocked.
async function withDb<T>(
  use: (db: Awaited<ReturnType<typeof open>>) => Promise<T>,
): Promise<T> {
  const db = await open();
  try {
    return await use(db);
  } finally {
    db.close();
  }
}

function open() {
  return openDB<BivyDb>("bivy", 1, {
    upgrade: (db) => {
      db.createObjectStore("trips", { keyPath: "id" });
    },
  });
}

export function loadTrips(): Promise<Trip[]> {
  return withDb((db) => db.getAll("trips"));
}

export async function putTrip(trip: Trip): Promise<void> {
  await withDb((db) => db.put("trips", trip));
}

export function deleteTrip(id: string): Promise<void> {
  return withDb((db) => db.delete("trips", id));
}
