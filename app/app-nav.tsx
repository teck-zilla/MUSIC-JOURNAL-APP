import Link from 'next/link';
import { OfflineSyncBridge } from './offline-sync-bridge';
import { SignOutButton } from './sign-out-button';

type AppNavProps = {
  activePath:
    | '/'
    | '/search'
    | '/discover'
    | '/insights'
    | '/community'
    | '/profile'
    | '/settings';
  displayName: string;
  memberId: string;
};

const NAV_ITEMS: ReadonlyArray<{
  href:
    | '/'
    | '/search'
    | '/discover'
    | '/insights'
    | '/community'
    | '/profile'
    | '/settings';
  label: string;
}> = [
  { href: '/', label: 'Journal' },
  { href: '/search', label: 'Search' },
  { href: '/discover', label: 'Discover' },
  { href: '/insights', label: 'Insights' },
  { href: '/community', label: 'Community' },
  { href: '/profile', label: 'Profile' },
  { href: '/settings', label: 'Settings' },
];

export function AppNav({ activePath, displayName, memberId }: AppNavProps) {
  return (
    <>
      <a href="#main-content" className="skip-link">
        Skip to main content
      </a>
      <header className="app-header">
        <div className="app-header-inner">
          <div className="row">
            <Link href="/" className="brand-link">
              Music Story
            </Link>
            <nav aria-label="Main navigation" className="nav-links">
              {NAV_ITEMS.map((item) => (
                <Link
                  key={item.href}
                  href={item.href}
                  className="nav-link"
                  aria-current={activePath === item.href ? 'page' : undefined}
                >
                  {item.label}
                </Link>
              ))}
            </nav>
          </div>
          <div className="header-account">
            <span className="member-name">{displayName}</span>
            <SignOutButton />
          </div>
        </div>
      </header>
      <OfflineSyncBridge memberId={memberId} />
    </>
  );
}
