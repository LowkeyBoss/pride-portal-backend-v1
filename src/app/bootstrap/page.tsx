import type { Metadata } from "next";
import { bootstrapFeatureState } from "@/lib/bootstrap-feature";
import BootstrapConsole from "./BootstrapConsole";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Pride Haven — Private database initialization",
  robots: { index: false, follow: false },
};

export default function BootstrapPage() {
  const state = bootstrapFeatureState();
  return (
    <main className="wrap">
      <section className="card bootstrap-card">
        <p className="eyebrow">Pride Haven · private operator console</p>
        <h1>Database initialization</h1>
        <BootstrapConsole planning={state.planning} execution={state.execution} />
      </section>
    </main>
  );
}
