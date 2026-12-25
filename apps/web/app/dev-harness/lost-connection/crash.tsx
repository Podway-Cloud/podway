"use client";

import { useState } from "react";

export default function Crash() {
  const [message, setMessage] = useState<string | null>(null);
  if (message) throw new TypeError(message);
  return (
    <main>
      <h1>Page works</h1>
      <button onClick={() => setMessage("network error")}>Lose the connection</button>
      <button onClick={() => setMessage("x is undefined")}>Real bug</button>
    </main>
  );
}
