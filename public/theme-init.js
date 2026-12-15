/*
 * ASCEND Theme Initialization
 * Runs synchronously before page paint to avoid FOUC (Flash of Unstyled Content).
 * Determines the correct theme (dark/light) from localStorage or system preference.
 *
 * §35: the stored preference is ONE value — ascend_theme_mode
 * ('light' | 'dark' | 'system'). 'system' (or no recorded mode)
 * resolves from matchMedia at paint time. Legacy keys
 * (ascend_theme + ascend_has_custom_theme) and the store blob's
 * legacy pair are still read as a fallback for users whose mode
 * key has not been written yet; the store rewrites all keys in
 * the new shape on the next theme action or load.
 */
(function () {
  try {
    var mode = localStorage.getItem('ascend_theme_mode');
    if (mode !== 'light' && mode !== 'dark' && mode !== 'system') {
      mode = null;
      var customFlag = localStorage.getItem('ascend_has_custom_theme');
      var standaloneTheme = localStorage.getItem('ascend_theme');
      if (customFlag === 'true' && (standaloneTheme === 'dark' || standaloneTheme === 'light')) {
        mode = standaloneTheme;
      } else if (customFlag === 'false') {
        mode = 'system';
      } else {
        var stored = localStorage.getItem('ascend_store');
        if (stored) {
          var parsed = JSON.parse(stored);
          var s = parsed.state || parsed;
          if (s) {
            if (s.themeMode === 'light' || s.themeMode === 'dark' || s.themeMode === 'system') {
              mode = s.themeMode;
            } else if (s.hasCustomTheme && (s.theme === 'dark' || s.theme === 'light')) {
              mode = s.theme;
            }
          }
        }
      }
    }

    var theme;
    if (mode === 'light' || mode === 'dark') {
      theme = mode;
    } else if (window.matchMedia) {
      theme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    } else {
      theme = 'dark';
    }

    if (theme === 'light') {
      document.documentElement.classList.remove('dark');
      document.documentElement.classList.add('light');
      document.documentElement.setAttribute('data-theme', 'light');
    } else {
      document.documentElement.classList.add('dark');
      document.documentElement.classList.remove('light');
      document.documentElement.setAttribute('data-theme', 'dark');
    }

    // P3-R2: stamp <html lang> from the persisted language before
    // first paint, so the AppShell tab labels (CSS-keyed off lang)
    // paint in the stored language instead of flashing English on
    // a Hindi cold start. ClientApp's runtime effect keeps lang in
    // sync after hydration; this only covers the pre-hydration hold.
    try {
      var langStored = localStorage.getItem('ascend_store');
      if (langStored) {
        var langParsed = JSON.parse(langStored);
        var langState = langParsed.state || langParsed;
        var lang = langState && langState.uiPreferences && langState.uiPreferences.language;
        if (lang === 'hi' || lang === 'en') {
          document.documentElement.setAttribute('lang', lang);
        }
      }
    } catch (e) {}

    // P2-P5: stamp the accent vars cached by cacheAccentVarsForBoot
    // (src/lib/accent-themes.ts) so a non-vermilion accent does not
    // flash vermilion on the pre-hydration shell. Both modes are
    // cached; pick the resolved one. Strict allowlist: known var
    // names only, plain color/triplet values only — anything else
    // in storage is ignored and hydration applies the real vars.
    try {
      var accentRaw = localStorage.getItem('ascend_accent_vars');
      if (accentRaw) {
        var accentVars = JSON.parse(accentRaw)[theme];
        var allowed = {
          '--accent': 1, '--accent-dim': 1, '--accent-glow': 1,
          '--accent-hex': 1, '--accent-text': 1, '--accent-on': 1,
          '--accent-on-dim': 1, '--accent-subtle': 1
        };
        if (accentVars && typeof accentVars === 'object') {
          for (var key in accentVars) {
            var value = accentVars[key];
            if (
              allowed[key] &&
              typeof value === 'string' &&
              value.length <= 40 &&
              /^[#a-zA-Z0-9(),. %]+$/.test(value)
            ) {
              document.documentElement.style.setProperty(key, value);
            }
          }
        }
      }
    } catch (e) {}
  } catch (e) {}
})();
