"use client";

import { useEffect } from "react";
import { installKeyboardHandoff } from "@/lib/keyboard-handoff";

/** Opens the iOS keyboard on the tap that leads to the "Name it" step (lib/keyboard-handoff). */
export default function KeyboardHandoff() {
  useEffect(() => installKeyboardHandoff(), []);
  return null;
}
