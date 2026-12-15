"use client";
import type { ReactNode } from "react";
import { track } from "@/lib/track";

/** Records which way a new user starts (first_pod_choice): the nearest [data-choice] of the clicked link. */
export default function FirstPodTrack({ children }: { children: ReactNode }) {
  return (
    <div
      onClickCapture={(e) => {
        const el = (e.target as HTMLElement).closest("[data-choice]");
        const choice = el?.getAttribute("data-choice");
        if (choice && (e.target as HTMLElement).closest("a")) track("first_pod_choice", { choice, env: el?.getAttribute("data-env") ?? null });
      }}
    >
      {children}
    </div>
  );
}
