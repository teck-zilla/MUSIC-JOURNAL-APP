import Link from 'next/link';
import {
  AI_PRIVACY_STATEMENT,
  NOTES_PRIVACY_STATEMENT,
  SYSTEM_DATA_DISCLOSURES,
} from '@/lib/account-privacy';

export default function PrivacyPage() {
  return (
    <main id="main-content" className="page-shell stack">
      <section className="card stack">
        <h1>Privacy Policy</h1>
        <p className="muted">
          Music Story is a private music journal. Founder-supplied final legal
          text will replace this summary before public launch (NFR-4).
        </p>

        <div className="stack">
          <h2 className="section-subheading">Your journal stays private</h2>
          <p>{NOTES_PRIVACY_STATEMENT}</p>
        </div>

        <div className="stack">
          <h2 className="section-subheading">System data we hold</h2>
          <ul className="privacy-list">
            {SYSTEM_DATA_DISCLOSURES.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </div>

        <div className="stack">
          <h2 className="section-subheading">Discover AI explanations</h2>
          <p>{AI_PRIVACY_STATEMENT}</p>
        </div>

        <div className="stack">
          <h2 className="section-subheading">Your rights</h2>
          <p>
            You can export your data as JSON or permanently delete your account
            at any time from Settings.
          </p>
        </div>

        <div className="row">
          <Link href="/signin" className="button-secondary">
            Back to Sign in
          </Link>
          <Link href="/terms" className="button-secondary">
            Terms of Use
          </Link>
        </div>
      </section>
    </main>
  );
}
