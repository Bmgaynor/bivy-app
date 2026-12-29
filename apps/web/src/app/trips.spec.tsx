import "fake-indexeddb/auto";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadTrips } from "../trip-store";
import App from "./app";

const fill = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const click = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));
const picker = () => screen.findByRole("combobox", { name: "Trip" });
const fieldValue = (label: string) =>
  (screen.getByLabelText(label) as HTMLInputElement).value;
const message = () => fieldValue("Message to send");

async function addTrip(name = "North ridge", start = "47.6, -121.8") {
  click(await waitFor(() => screen.getByText(/^Add a/).textContent ?? ""));
  fill("Name", name);
  fill("Start (latitude, longitude)", start);
  fill("End (optional)", "47.65, -121.75");
  fill("Lowest, ft", "5000");
  fill("Highest, ft", "8000");
  fill("Route notes (never sent)", "secret stash");
  click("Save trip");
  await picker();
}

describe("trips", () => {
  beforeEach(() => {
    globalThis.indexedDB = new IDBFactory();
    localStorage.clear();
    localStorage.setItem("bivy.number", "+18005551234");
  });
  afterEach(() => vi.unstubAllGlobals());

  it("adds a saved trip to the message, and never its notes", async () => {
    render(<App />);
    await addTrip();
    click("Wind");

    expect(message()).toBe("47.6,-121.8 | ski 5-8k: wind next 12h?");
    click("Trip end");
    expect(message()).toBe("47.65,-121.75 | ski 5-8k: wind next 12h?");
    expect(
      screen
        .getByRole("link", { name: "Open in Messages" })
        .getAttribute("href"),
    ).not.toContain("secret");
  });

  it("keeps trips and the picked one across a restart", async () => {
    const { unmount } = render(<App />);
    await addTrip();
    fill("Latitude, longitude", "47.7, -121.9");
    unmount();

    render(<App />);
    expect((await picker()).textContent).toContain("North ridge");
    click("Wind");
    // Reopening keeps the last coordinates rather than jumping to the start
    expect(message()).toBe("47.7,-121.9 | ski 5-8k: wind next 12h?");
  });

  it("goes back to a plain message with no trip picked", async () => {
    render(<App />);
    await addTrip();
    fireEvent.change(await picker(), { target: { value: "" } });
    click("Wind");
    expect(message()).toBe("47.6,-121.8 | wind next 12h?");
  });

  it("moves to the start of the trip you pick", async () => {
    render(<App />);
    await addTrip();
    await addTrip("South bowl", "46.8, -121.7");
    const [first] = (await loadTrips()).filter((t) => t.name === "North ridge");
    fireEvent.change(await picker(), { target: { value: first.id } });
    expect(fieldValue("Latitude, longitude")).toBe("47.6, -121.8");
  });

  it("follows an edited start point", async () => {
    render(<App />);
    await addTrip();
    click("Edit trip");
    fill("Start (latitude, longitude)", "47.9, -121.8");
    click("Save trip");
    await picker();

    expect(fieldValue("Latitude, longitude")).toBe("47.9, -121.8");
    expect(await loadTrips()).toHaveLength(1);
  });

  it("deletes a trip only after confirming", async () => {
    render(<App />);
    await addTrip();
    click("Edit trip");
    click("Delete trip");
    expect(await loadTrips()).toHaveLength(1);
    click("Yes, delete");

    await screen.findByRole("button", { name: "Add a trip" });
    expect(await loadTrips()).toEqual([]);
  });

  it("explains what's wrong and saves nothing", async () => {
    render(<App />);
    click(await waitFor(() => screen.getByText(/^Add a/).textContent ?? ""));
    click("Save trip");

    expect(screen.getByText("Give the trip a name.")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByLabelText("Name"));
    fill("Name", "North ridge");
    expect(screen.queryByText("Give the trip a name.")).toBeNull();
    expect(await loadTrips()).toEqual([]);
  });

  it("copies the trip as text, or shows it when the clipboard is refused", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    render(<App />);
    await addTrip();

    click("Copy as text");
    await screen.findByText("Trip copied.");
    expect(writeText.mock.calls[0][0]).toContain("Route: secret stash");

    writeText.mockRejectedValue(new Error("denied"));
    click("Copy as text");
    await screen.findByLabelText("Trip as text");
    expect(fieldValue("Trip as text")).toContain("North ridge");
  });

  it("still composes when the browser has no trip storage", async () => {
    vi.stubGlobal("indexedDB", undefined);
    render(<App />);
    await screen.findByText(/won't store trips/);
    fill("Latitude, longitude", "47.6, -121.8");
    click("Wind");
    expect(message()).toBe("47.6,-121.8 | wind next 12h?");
  });
});
