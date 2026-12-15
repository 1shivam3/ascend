import ClientApp from '@/components/ClientApp';

/**
 * PERF-2: this route is a server component so the initial HTML
 * prerenders the static AppShell (brand + skeleton + tab bar)
 * inside ClientApp's pre-hydration gate — meaningful first paint
 * before JS hydrates, on web and in the native static export.
 * All interactive state lives in ClientApp.
 */
export default function AppPage() {
  return <ClientApp />;
}
