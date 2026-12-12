import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "How Guest Signal Works",
  description:
    "MintyStays explains how Guest Signal is calculated without blending it with Editor Score.",
  alternates: { canonical: "/guest-signal" },
  openGraph: { title: "How Guest Signal Works", url: "/guest-signal" },
};

export default function GuestSignalPage() {
  return (
    <main id="main-content" className="detail-shell">
      <article className="detail-main explainer-main">
        <Link className="detail-back" href="/">
          Back to map
        </Link>
        <section className="detail-hero">
          <div className="detail-intro">
            <span className="eyebrow">Transparent formula</span>
            <h1>How Guest Signal works</h1>
            <p className="detail-summary">
              Guest Signal measures how often guests report effective cooling. Recent
              summer stays carry the most weight. Editor Score comes from a separate
              check and never enters the calculation.
            </p>
          </div>
          <aside className="detail-score-card">
            <span className="eyebrow">When we show a score</span>
            <p className="score-note">
              A stay needs at least three cooling mentions and a combined weight of at
              least 1. Older or off-season reports can leave a stay unscored even after
              three mentions.
            </p>
          </aside>
        </section>

        <section className="detail-grid">
          <div className="detail-panel">
            <span className="eyebrow">Inputs</span>
            <h2>What counts</h2>
            <ul className="explainer-list">
              <li>We count positive, neutral and negative mentions of room cooling.</li>
              <li>
                Only positive mentions raise the share of guests reporting effective
                cooling.
              </li>
              <li>
                We use the date the guest wrote the report. Undated reports carry zero
                weight.
              </li>
              <li>Reports of broken AC in the past 365 days also reduce the score.</li>
            </ul>
          </div>
          <div className="detail-panel">
            <span className="eyebrow">Weights</span>
            <h2>Who said it</h2>
            <ul className="explainer-list">
              <li>A cooling mention from an imported guest review starts at 1.</li>
              <li>An anonymous report starts at 1.25.</li>
              <li>A verified Insider report starts at 2.5.</li>
            </ul>
          </div>
        </section>

        <section className="detail-panel">
          <span className="eyebrow">Calculation</span>
          <h2>How the number is produced</h2>
          <ol className="explainer-list">
            <li>Each report loses half its weight every 540 days.</li>
            <li>
              In Lisbon, June through September keep full weight. May and October keep
              70%, April and November keep 40%, and December through March keep 20%.
            </li>
            <li>
              We add 4.4 to the positive weight and 8 to the total weight, then divide
              the two and round to a percentage. This pulls small samples toward 55%.
            </li>
            <li>
              We deduct 10 points per unit of recent broken AC weight, rounded to the
              nearest point and capped at 40. The final score stays between 0 and 100.
            </li>
            <li>
              Confidence reflects how precisely the evidence supports the score. A wider
              range of plausible results means lower confidence.
            </li>
          </ol>
        </section>
      </article>
    </main>
  );
}
