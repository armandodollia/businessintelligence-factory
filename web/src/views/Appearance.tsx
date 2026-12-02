import { COLOR_MODES, useThemeSettings, type ColorMode } from '../logic/theme.js';

const MODE_LABELS: Record<ColorMode, string> = { system: 'Follow the system', light: 'Light', dark: 'Dark' };

/**
 * Settings → Appearance: which theme file the app reads and whether it is light or dark. Both are kept in
 * this browser only (the server and its data are not touched). Themes themselves are files: docs/ui/theming.md.
 */
export function Appearance() {
  const t = useThemeSettings();
  const current = t.themes.find((x) => x.id === t.themeId);
  return (
    <section aria-labelledby="appearance">
      <h2 id="appearance">Appearance</h2>
      <p className="muted">
        Each theme is one file in <code>web/public/themes/</code>. Your choice is kept in this browser.
      </p>
      {t.error && <div className="error">Could not read a theme: {t.error}</div>}
      <div className="row wrap">
        <label className="inline">
          Theme
          <select aria-label="Theme" value={t.themeId ?? ''} onChange={(e) => void t.chooseTheme(e.currentTarget.value)}>
            {t.themeId && !t.themes.some((x) => x.id === t.themeId) && <option value={t.themeId}>{t.themeId}</option>}
            {t.themes.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
              </option>
            ))}
          </select>
        </label>
        <div className="segmented" role="group" aria-label="Colour mode">
          {COLOR_MODES.map((m) => (
            <button key={m} type="button" aria-pressed={t.mode === m} onClick={() => t.chooseMode(m)}>
              {MODE_LABELS[m]}
            </button>
          ))}
        </div>
      </div>
      {current?.description && <p className="small muted">{current.description}</p>}
    </section>
  );
}
