// Dev-only harness (404 in production): a page that crashes with the error a broken page refresh gives.
import { notFound } from "next/navigation";
import Crash from "./crash";

export const dynamic = "force-dynamic";

export default function Harness() {
  if (process.env.NODE_ENV === "production") notFound();
  return <Crash />;
}
