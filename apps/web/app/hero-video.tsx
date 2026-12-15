"use client";

import { useRef } from "react";
import { track } from "@/lib/track";

/** The "how to get your free pod" walkthrough (GTM, 2026-12-14). No autoplay: it has a voiceover.
 * Captions are burned into the picture, so the VTT track is there for assistive tech but off by default. */
export default function HeroVideo({ className, landing }: { className?: string; landing: "main" | "selfhost" }) {
  const played = useRef(false);
  // The self-host landing has its own cut ("Host an open-source app on Podway"), GTM 2026-12-14.
  const base = landing === "selfhost" ? "/video/free-pod-selfhost" : "/video/free-pod";
  return (
    <video
      className={className}
      controls
      playsInline
      preload="metadata"
      poster={`${base}-poster.jpg`}
      width={1280}
      height={720}
      data-testid="hero-video"
      onPlay={() => {
        if (played.current) return;
        played.current = true;
        track("hero_video_play", { landing });
      }}
    >
      <source src={`${base}.mp4`} type="video/mp4" />
      <track kind="captions" srcLang="en" label="English" src={`${base}.en.vtt`} />
    </video>
  );
}
