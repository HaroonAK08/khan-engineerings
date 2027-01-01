"use client";

import { useSyncExternalStore } from "react";

const KEY = "ke-sidebar-hidden";
const EVENT = "ke-sidebar-change";

function read() {
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

function subscribe(onChange: () => void) {
  window.addEventListener(EVENT, onChange);
  return () => window.removeEventListener(EVENT, onChange);
}

/** Whether the side menu is closed. Remembered on this computer. */
export function useSidebar() {
  const hidden = useSyncExternalStore(subscribe, read, () => false);
  function toggle() {
    try {
      localStorage.setItem(KEY, hidden ? "0" : "1");
    } catch {
      return;
    }
    window.dispatchEvent(new Event(EVENT));
  }
  return { hidden, toggle };
}
