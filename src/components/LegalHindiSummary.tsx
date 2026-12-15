/**
 * LEG-19: Hindi summary at the top of the legal pages.
 *
 * The legal documents themselves are English-only (owner has
 * deprioritized full Hindi translation). For the India-first
 * audience, a short Hindi summary of the essentials is better than
 * nothing — provided it cannot be mistaken for the policy itself.
 * The box therefore states, in Hindi, that it is only a summary
 * and the English text below is the authoritative version.
 * Machine-written Hindi (parity-level, not native-reviewed).
 */
export default function LegalHindiSummary({
  summary,
}: {
  summary: string;
}) {
  return (
    <section
      lang="hi"
      aria-label="हिंदी सारांश"
      className="rounded-2xl border border-border/60 bg-bg-secondary/60 px-4 py-3 space-y-1.5"
    >
      <h2 className="text-xs font-bold font-mono uppercase tracking-wide text-text-primary">
        हिंदी सारांश
      </h2>
      <p className="text-xs text-text-secondary leading-relaxed">{summary}</p>
      <p className="text-xs text-text-muted leading-relaxed">
        यह केवल सारांश है। नीचे दिया गया अंग्रेज़ी पाठ ही आधिकारिक और
        कानूनी रूप से मान्य संस्करण है।
      </p>
    </section>
  );
}
