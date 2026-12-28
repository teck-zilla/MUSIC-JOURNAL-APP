import Link from 'next/link';

export default function TermsPage() {
  return (
    <main id="main-content" className="page-shell stack">
      <section className="card stack">
        <h1>Terms of Use</h1>
        <p className="muted">
          Founder-supplied final legal terms will replace this placeholder copy
          before public launch (NFR-4).
        </p>

        <div className="stack">
          <h2 className="section-subheading">Eligibility</h2>
          <p>
            You must be 13 or older to create an account and use Music Story.
          </p>
        </div>

        <div className="stack">
          <h2 className="section-subheading">Community sharing</h2>
          <p>
            Sharing an entry to Music Story Community is optional and off by
            default. Shared entries can be reported by other members and are
            hidden automatically after two separate reports for review.
          </p>
        </div>

        <div className="stack">
          <h2 className="section-subheading">Streaming connections and previews</h2>
          <p>
            Streaming platform connections in Music Story are simulated demos
            and do not access your streaming accounts. 30-second previews and
            album artwork are provided by Apple Music via the iTunes Search API.
          </p>
        </div>

        <div className="row">
          <Link href="/signin" className="button-secondary">
            Back to Sign in
          </Link>
          <Link href="/privacy" className="button-secondary">
            Privacy Policy
          </Link>
        </div>
      </section>
    </main>
  );
}
