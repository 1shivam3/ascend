/**
 * PERF-2: server-rendered static shell.
 *
 * The initial HTML used to be a splash screen only, so LCP waited
 * for JS download + hydration + store rehydration before anything
 * meaningful painted. This shell is pure markup (no hooks, no
 * client directive): the server page prerenders it into the HTML,
 * first paint shows brand + layout-mirroring skeleton + tab bar,
 * and the client app replaces it in place once hydrated. Same
 * max-width, padding, card shapes and bottom-bar height as the
 * real layout, so the swap does not shift content (CLS).
 *
 * P3-R2: tab labels ship in BOTH languages; CSS shows the pair
 * matching <html lang>, which theme-init.js stamps pre-paint from
 * the persisted preference (ClientApp keeps it in sync after
 * hydration). A Hindi cold start therefore never paints English
 * labels that flip once the dictionary lands. The Hindi strings
 * mirror i18n/hi.ts nav.* — a regression test pins them equal.
 * The shell is decorative while loading (aria-hidden skeleton, one
 * status label for AT).
 *
 * P2-P5: geometry mirrors the real chrome exactly — content uses
 * Home's max-w-md px-5 with .page's safe-area top padding and
 * page-bottom-safe clearance; tab items reuse .native-tab-item
 * (min-h-48, py-1) with a 20px icon placeholder, mt-1 0.75rem
 * label and the active indicator, matching ClientApp's bar. The
 * old shell bar (py-2 + 24px icon + text-2xs) was ~12px taller and
 * shrank at hydration. Accent vars are stamped pre-paint by
 * theme-init.js (P2-P5), so the active tab no longer flashes
 * vermilion for non-vermilion users.
 */
export default function AppShell() {
  return (
    <div className="min-h-[100dvh] bg-bg-primary text-text-primary">
      <div role="status" aria-label="Loading ASCEND" className="sr-only" />
      <div
        aria-hidden
        className="w-full max-w-md mx-auto px-5 page-bottom-safe space-y-5 select-none"
        style={{ paddingTop: 'calc(0.75rem + env(safe-area-inset-top, 0px))' }}
      >
        <div className="flex items-center justify-between pt-1">
          <div className="font-display text-[1.75rem] font-semibold leading-none tracking-wide">
            ASCEND
          </div>
          <div className="flex items-center gap-2">
            <div className="w-9 h-9 rounded-full bg-bg-secondary/80" />
            <div className="w-9 h-9 rounded-full bg-bg-secondary/80" />
          </div>
        </div>
        <div className="card p-5 bg-bg-card border border-border/70 rounded-2xl space-y-4">
          <div className="flex items-center justify-between">
            <div className="h-3 w-24 bg-bg-secondary/80 rounded-md" />
            <div className="h-3 w-16 bg-bg-secondary/60 rounded-md" />
          </div>
          <div className="h-6 w-48 bg-bg-secondary rounded-md" />
          <div className="h-3.5 w-32 bg-bg-secondary/70 rounded-md" />
          <div className="h-12 w-full bg-bg-secondary/90 rounded-xl mt-2" />
        </div>
        <div className="space-y-3">
          <div className="h-24 w-full bg-bg-card border border-border/70 rounded-2xl" />
          <div className="h-24 w-full bg-bg-card border border-border/70 rounded-2xl" />
          <div className="h-24 w-full bg-bg-card border border-border/70 rounded-2xl" />
        </div>
      </div>
      <div aria-hidden className="fixed inset-x-0 bottom-0 z-40 lg:hidden">
        <nav className="native-tab-bar">
          {[
            ['Today', 'आज'],
            ['Train', 'ट्रेनिंग'],
            ['Progress', 'प्रगति'],
            ['Fuel', 'पोषण'],
            ['You', 'आप'],
          ].map(([en, hi], i) => (
            <span
              key={en}
              className={`native-tab-item ${i === 0 ? 'active' : ''}`}
            >
              {i === 0 && <span className="native-tab-indicator" />}
              <span className="w-5 h-5 rounded-md bg-bg-secondary/80" />
              <span
                className={`mt-1 max-w-full truncate text-[0.75rem] ${
                  i === 0 ? 'font-semibold text-accent-text' : 'font-normal text-text-muted'
                }`}
              >
                <span className="shell-label-en">{en}</span>
                <span className="shell-label-hi">{hi}</span>
              </span>
            </span>
          ))}
        </nav>
      </div>
    </div>
  );
}
