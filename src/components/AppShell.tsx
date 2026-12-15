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
 * Tab labels are static English in the shell; the hydrated app
 * renders the stored language. The shell is decorative while
 * loading (aria-hidden skeleton, one status label for AT).
 */
export default function AppShell() {
  return (
    <div className="min-h-[100dvh] bg-bg-primary text-text-primary">
      <div role="status" aria-label="Loading ASCEND" className="sr-only" />
      <div aria-hidden className="w-full max-w-md mx-auto px-5 pt-4 pb-24 space-y-5 select-none">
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
          {['Today', 'Train', 'Progress', 'Fuel', 'You'].map((label, i) => (
            <span
              key={label}
              className={`flex flex-col items-center gap-1 py-2 text-2xs font-medium ${
                i === 0 ? 'text-accent' : 'text-text-secondary'
              }`}
            >
              <span className="w-6 h-6 rounded-md bg-bg-secondary/80" />
              {label}
            </span>
          ))}
        </nav>
      </div>
    </div>
  );
}
