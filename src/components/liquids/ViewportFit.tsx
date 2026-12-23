"use client";

import { useSyncExternalStore } from "react";
import type { ReactNode } from "react";

// Approximate CSS viewport at 75% browser zoom on a 1917 × 987 window.
const REFERENCE_WIDTH = 1917 / 0.75;
const REFERENCE_HEIGHT = 987 / 0.75;

function subscribeToViewport(callback: () => void) {
  window.addEventListener("resize", callback);
  return () => window.removeEventListener("resize", callback);
}

function getViewportScale() {
  const { innerWidth, innerHeight } = window;
  return innerWidth > 0 && innerHeight > 0
    ? Math.min(innerWidth / REFERENCE_WIDTH, innerHeight / REFERENCE_HEIGHT)
    : 1;
}

function getServerScale() {
  return 1;
}

/** Scales the complete dashboard while keeping its internal layout proportional. */
export function ViewportFit({ children }: { children: ReactNode }) {
  const scale = useSyncExternalStore(subscribeToViewport, getViewportScale, getServerScale);

  return (
    <div className="liquids-viewport">
      <div
        className="liquids-viewport__content"
        style={{
          width: `${100 / scale}%`,
          height: `${100 / scale}%`,
          transform: `scale(${scale})`,
        }}
      >
        {children}
      </div>
    </div>
  );
}