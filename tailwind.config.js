/** @type {import('tailwindcss').Config} */
module.exports = {
  darkMode: 'class',
  content: [
    './src/**/*.{js,ts,jsx,tsx,mdx}',
  ],
  theme: {
    extend: {
      colors: {
        // Core Named Brand Reference Tokens
        brand: {
          graphite: '#171916',
          chalk: '#F3F0E7',
          vermilion: '#E44427',
          sage: '#858076',
          // UI-1b-08: WhatsApp share green — third-party brand colour,
          // tokenized as a documented exception (globals.css
          // --brand-whatsapp / --brand-whatsapp-hover).
          whatsapp: 'rgb(var(--brand-whatsapp) / <alpha-value>)',
          whatsappHover: 'rgb(var(--brand-whatsapp-hover) / <alpha-value>)',
        },
        graphite: {
          DEFAULT: '#171916',
          surface: '#212420',
          elevated: '#2A2E29',
          border: '#2C302B',
        },
        chalk: {
          DEFAULT: '#F3F0E7',
          surface: '#FFFFFF',
          sunken: '#E8E5DC',
          border: '#E2DFD6',
        },
        vermilion: {
          DEFAULT: '#E44427',
          dim: '#C7351B',
          glow: 'rgba(228, 68, 39, 0.20)',
          subtle: 'rgba(228, 68, 39, 0.12)',
        },
        sage: {
          DEFAULT: '#858076',
          dim: '#6E6A61',
          subtle: 'rgba(133, 128, 118, 0.15)',
        },
        bg: {
          primary: 'rgb(var(--bg-primary) / <alpha-value>)',
          secondary: 'rgb(var(--bg-secondary) / <alpha-value>)',
          tertiary: 'rgb(var(--bg-tertiary) / <alpha-value>)',
          card: 'rgb(var(--bg-card) / <alpha-value>)',
          elevated: 'rgb(var(--bg-elevated) / <alpha-value>)',
        },
        surface: {
          DEFAULT: 'rgb(var(--bg-card) / <alpha-value>)',
          highlight: 'rgb(var(--bg-secondary) / <alpha-value>)',
          elevated: 'rgb(var(--bg-elevated) / <alpha-value>)',
        },
        text: {
          primary: 'rgb(var(--text-primary) / <alpha-value>)',
          secondary: 'rgb(var(--text-secondary) / <alpha-value>)',
          muted: 'rgb(var(--text-muted) / <alpha-value>)',
        },
        accent: {
          DEFAULT: 'rgb(var(--accent) / <alpha-value>)',
          dim: 'rgb(var(--accent-dim) / <alpha-value>)',
          glow: 'var(--accent-glow)',
          vermilion: '#E44427',
          text: 'var(--accent-text)',
          on: 'var(--accent-on)',
          // P2-U3: label on the hover/active dim fill (see accent-themes onDim).
          'on-dim': 'var(--accent-on-dim)',
          subtle: 'var(--accent-subtle)',
        },
        border: {
          DEFAULT: 'rgb(var(--border) / <alpha-value>)',
          primary: 'rgb(var(--border) / <alpha-value>)',
          subtle: 'rgb(var(--border-subtle) / <alpha-value>)',
          hover: 'rgb(var(--border-hover) / <alpha-value>)',
        },
        // Phase 4, Task 4.4: habit colours resolve from the globals.css
        // tokens (same values both themes) so utilities and the matrix
        // fills share one source — see src/lib/habit-tokens.ts.
        water: 'rgb(var(--habit-water) / <alpha-value>)',
        protein: 'rgb(var(--habit-protein) / <alpha-value>)',
        creatine: 'rgb(var(--habit-creatine) / <alpha-value>)',
        // Phase 4, Task 4.5: the macro set (Fuel labels + bars, meal
        // detail, coach surfaces). Calories is NOT here — it stays
        // the accent token by design.
        macro: {
          protein: 'rgb(var(--macro-protein) / <alpha-value>)',
          carbs: 'rgb(var(--macro-carbs) / <alpha-value>)',
          fat: 'rgb(var(--macro-fat) / <alpha-value>)',
        },
        weight: '#A78BFA',
        // D2 fix (UX redesign): success is NO LONGER sage. Light #157347
        // on #E6F4EA, dark #4ADE80 on rgba(74,222,128,0.15) — see
        // globals.css --success / --success-bg. Always paired with a
        // check icon + label, never color alone.
        success: 'rgb(var(--success) / <alpha-value>)',
        warning: 'rgb(var(--warning) / <alpha-value>)',
        danger: 'rgb(var(--danger) / <alpha-value>)',
        error: 'rgb(var(--danger) / <alpha-value>)',
        // UX-11: per-theme --info (was fixed #3b82f6: 3.68:1 light /
        // 4.07:1 dark as small text — failed AA in both themes).
        info: 'rgb(var(--info) / <alpha-value>)',
        // UX-3: label colour on solid bg-danger fills, per theme.
        'danger-on': 'var(--danger-on)',
      },
      // Batch 14d (P2-Z4 + text-accent residual): `text-accent` resolves
      // to the AA text shade (--accent-text), NOT the raw accent. Raw
      // accent as small text failed AA in both themes (vermilion light
      // 3.57:1 on page / 4.07:1 on card; dark 4.04:1 on card) across
      // ~367 sites, while fills/borders/rings keep the raw accent via
      // colors.accent above. text-accent-text/-on/-dim/-subtle are
      // inherited from colors.accent unchanged (deep merge). Icons
      // using text-accent get the same hue one step deeper (light) /
      // brighter (dark) — contrast improves, no site churn. The one
      // always-dark chip (FormCoach HUD) opts out explicitly.
      textColor: {
        accent: {
          DEFAULT: 'var(--accent-text)',
        },
      },
      fontFamily: {
        sans: ['var(--font-sans)', 'Inter', 'var(--font-devanagari)', 'system-ui', '-apple-system', 'sans-serif'],
        // Display: Barlow Condensed, wired ONLY for display headings
        // ≥28px + wordmark (design-system §4). Devanagari glyphs fall
        // back per-glyph to Noto; if a live check shows mixed-script
        // inconsistency, the fallback is Inter-only with tight tracking.
        display: ['var(--font-display)', 'Barlow Condensed', 'var(--font-devanagari)', 'Inter', 'system-ui', 'sans-serif'],
        mono: ['ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'],
      },
      fontSize: {
        // Label floor (UX-8, Batch 11b): 2xs is 11px and is reserved for
        // pure meta — eyebrow/uppercase labels, badges/chips, timestamps,
        // units and dense-row counts. Content a user must read to act
        // (paragraphs, instructions, field labels, button labels/subtext,
        // list content, values) uses text-xs (12px) or larger. No text
        // below 11px: the former 9px/10px arbitrary sizes were raised to
        // this floor; do not reintroduce text-[0.5625rem]/[0.625rem].
        '2xs': ['0.6875rem', { lineHeight: '0.875rem' }],
        label:   ['12px', '16px'],
        body:    ['14px', '20px'],
        title:   ['17px', '24px'],
        pageTitle: ['22px', '28px'],
        display: ['32px', '36px'],
        prominent: ['28px', '32px'],
        compactMetric: ['20px', '24px'],
        chartLabel: ['11px', '14px'],
      },
      boxShadow: {
        xs: '0 1px 2px 0 rgba(0, 0, 0, 0.04)',
      },
      animation: {
        'fade-in': 'fadeIn 0.25s ease-out',
        'slide-up': 'slideUp 0.25s ease-out',
        'slide-up-opaque': 'slideUpOpaque 0.25s ease-out',
        'scale-in': 'scaleIn 0.2s ease-out',
        'tab-enter': 'tabEnter 0.22s ease-out',
      },
      keyframes: {
        fadeIn: {
          '0%': { opacity: '0' },
          '100%': { opacity: '1' },
        },
        tabEnter: {
          '0%': { opacity: '0', transform: 'translateY(6px) scale(0.995)' },
          '100%': { opacity: '1', transform: 'translateY(0) scale(1)' },
        },
        slideUp: {
          '0%': { opacity: '0', transform: 'translateY(8px)' },
          '100%': { opacity: '1', transform: 'translateY(0)' },
        },
        // Sheet entrance WITHOUT opacity: a sheet that fades in is
        // translucent mid-animation, so the page behind ghosts through
        // it and labels collide (phone recording, 2026-11-06). Motion
        // only — the sheet is fully opaque from the first frame.
        slideUpOpaque: {
          '0%': { transform: 'translateY(8px)' },
          '100%': { transform: 'translateY(0)' },
        },
        scaleIn: {
          '0%': { opacity: '0', transform: 'scale(0.96)' },
          '100%': { opacity: '1', transform: 'scale(1)' },
        },
      },
    },
  },
  plugins: [],
};
