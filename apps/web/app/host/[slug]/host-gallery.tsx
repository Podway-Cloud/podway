"use client";

import { useRef, useState } from "react";
import styles from "./host-page.module.css";

// The /host gallery: one scroll-snap track of captioned shots. Swipe on a phone (dots show where you are);
// on desktop the thumbnail strip picks a shot. Every image and caption is in the HTML for crawlers.
export function HostGallery({
  name,
  frameHost,
  shots,
  width,
  height,
}: {
  name: string;
  frameHost: string;
  shots: { src: string; caption: string; alt: string }[];
  width: number;
  height: number;
}) {
  const track = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(0);
  const go = (i: number) => {
    const t = track.current;
    if (t) t.scrollTo({ left: i * t.clientWidth, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    setActive(i);
  };
  const onScroll = () => {
    const t = track.current;
    if (t && t.clientWidth) setActive(Math.round(t.scrollLeft / t.clientWidth));
  };

  return (
    <div className={styles.gallery}>
      <div className={styles.frame}>
        <div className={styles.frameBar} aria-hidden>
          <span /><span /><span />
          <span className={styles.frameUrl}>{frameHost}</span>
        </div>
        <div
          ref={track}
          className={styles.track}
          onScroll={onScroll}
          tabIndex={0}
          role="region"
          aria-roledescription="carousel"
          aria-label={`${name} screenshots`}
        >
          {shots.map((s, i) => (
            <figure key={s.src} className={styles.slide} aria-label={`${i + 1} of ${shots.length}`}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                className={styles.shot}
                src={s.src}
                alt={s.alt}
                width={width}
                height={height}
                loading={i === 0 ? "eager" : "lazy"}
                fetchPriority={i === 0 ? "high" : undefined}
              />
              <figcaption className={styles.caption}>{s.caption}</figcaption>
            </figure>
          ))}
        </div>
      </div>
      <div className={styles.thumbs}>
        {shots.map((s, i) => (
          <button key={s.src} type="button" className={styles.thumb} aria-label={`Show: ${s.caption}`} aria-current={i === active} onClick={() => go(i)}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={s.src} alt="" width={width} height={height} loading="lazy" />
          </button>
        ))}
      </div>
      <div className={styles.dots}>
        {shots.map((s, i) => (
          <button key={s.src} type="button" className={styles.dot} aria-label={`Show screenshot ${i + 1}`} aria-current={i === active} onClick={() => go(i)} />
        ))}
      </div>
    </div>
  );
}
