"use client";

import { useEffect, useState } from "react";

// Whether this device is used by staff: signed in, or sign-in is switched off
// (local development). Public pages (the citizen status page) use it to show
// the staff navigation only to staff. Asked once per page load.

interface Me {
  mode: string;
  signedIn: boolean;
  /** Set for staff while a test run is on (PRD §9): marks are asked for; with `compare`, two engines read every letter. */
  evaluation?: { marks: boolean; compare: boolean } | null;
}

let meP: Promise<Me> | null = null;
const me = () =>
  (meP ??= fetch("/api/auth/me", { cache: "no-store" })
    .then((r) => (r.ok ? (r.json() as Promise<Me>) : { mode: "on", signedIn: false }))
    .catch(() => ({ mode: "on", signedIn: false })));

function useMe<T>(pick: (me: Me) => T, initial: T): T {
  const [value, setValue] = useState(initial);
  useEffect(() => {
    let live = true;
    void me().then((m) => live && setValue(pick(m)));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `pick` is a constant function at every call site
  }, []);
  return value;
}

const isStaff = (m: Me) => m.mode === "open" || m.signedIn;
const testRun = (m: Me) => (isStaff(m) && m.evaluation?.marks ? m.evaluation : null);

export function useIsStaff(): boolean {
  return useMe(isStaff, false);
}

/** The test run this device's staff are taking part in, or null. */
export function useTestRun(): { marks: boolean; compare: boolean } | null {
  return useMe(testRun, null);
}
