import { describe, expect, it } from "vitest";
import { canAccept, inBanner, myState, phase, readerState, summary, whenText, type Mine, type Reader, type Sent } from "./announcements";

const now = Date.parse("2027-01-05T10:00:00Z");
const base = { starts_at: "2027-01-05T09:00:00Z", ends_at: "2027-01-05T12:00:00Z" };
const mine = (o: Partial<Mine> = {}): Mine => ({ id: "a", kind: "overtime", title: "t", body: null, date: "2027-01-05", start_time: "15:00", end_time: "16:00",
  ...base, by: "Lead", leave_type: null, full: false, seen_at: null, got_it_at: null, answer: null, status: null, note: null, ...o });
const who = (o: Partial<Reader> = {}): Reader => ({ person_id: Math.random().toString(), name: "A", color: "#fff", team_id: null, login: true, seen_at: null, got_it_at: null, answer: null, answered_at: null, status: null, note: null, ...o });
const sent = (o: Partial<Sent> = {}): Sent => ({ id: "a", kind: "overtime", title: "t", body: null, team_ids: [], shift_template_ids: [], date: "2027-01-05", start_time: "15:00", end_time: "16:00",
  needed: 1, leave_type_id: null, ...base, told_at: null, stopped_at: null, by: "Lead", people: [who(), who()], ...o });

describe("banner", () => {
  it("shows until it is dealt with, full or over", () => {
    expect(inBanner(mine(), now)).toBe(true);
    expect(inBanner(mine({ answer: "declined" }), now)).toBe(false);
    expect(inBanner(mine({ full: true }), now)).toBe(false);
    expect(inBanner(mine(), Date.parse(base.ends_at))).toBe(false);
    expect(inBanner(mine(), Date.parse(base.starts_at) - 60_000)).toBe(true); // a clock that is behind doesn't hide it
    expect(inBanner(mine({ kind: "announcement", got_it_at: "x" }), now)).toBe(false);
  });
  it("lets someone who declined still accept, but not someone a lead decided on", () => {
    expect(canAccept(mine({ answer: "declined" }), now)).toBe(true);
    expect(canAccept(mine({ answer: "accepted", status: "removed" }), now)).toBe(false);
    expect(canAccept(mine({ kind: "announcement" }), now)).toBe(false);
  });
  it("reminds about Bayzat while a half day waits", () => {
    expect(myState(mine({ kind: "half_day", answer: "accepted", status: "pending" }), now)).toContain("Bayzat");
  });
});

describe("the sender's side", () => {
  it("knows its phase", () => {
    expect(phase(sent(), now)).toBe("up");
    expect(phase(sent({ people: [who({ answer: "accepted", status: "approved" })] }), now)).toBe("full");
    expect(phase(sent({ people: [who({ answer: "accepted", status: "removed" })] }), now)).toBe("up");
    expect(phase(sent({ stopped_at: "2027-01-05T09:30:00Z" }), now)).toBe("ended");
    expect(phase(sent(), Date.parse("2027-01-05T08:00:00Z"))).toBe("later");
    expect(phase(sent({ told_at: base.starts_at }), Date.parse("2027-01-05T08:59:00Z"))).toBe("up"); // sent, whatever this clock says
  });
  it("counts answers", () => {
    expect(summary(sent({ needed: 2, people: [who({ seen_at: "x", answer: "accepted", status: "approved" }), who({ answer: "declined", seen_at: "x" }), who()] })))
      .toBe("1 of 2 places taken · 1 declined · 1 no answer · seen by 2 of 3");
    expect(summary(sent({ kind: "announcement", people: [who({ seen_at: "x", got_it_at: "x" }), who()] }))).toBe("Seen by 1 of 2 · 1 pressed Got it");
  });
  it("says who has no sign-in", () => {
    expect(readerState("announcement", who({ login: false })).text).toBe("No sign-in yet");
    expect(readerState("overtime", who({ seen_at: "x" })).text).toBe("Seen, no answer yet");
  });
});

it("names the day only when it isn't today", () => {
  expect(whenText("2027-01-05T15:00:00Z", "Asia/Beirut", now)).toBe("5:00 PM");
  expect(whenText("2027-01-06T15:00:00Z", "Asia/Beirut", now)).toBe("Wed 6 Jan, 5:00 PM");
});
