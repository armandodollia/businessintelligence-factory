// @vitest-environment jsdom
/** Settings → Appearance: picking a theme file and a colour mode (web/src/views/Appearance.tsx, docs/ui/theming.md). */
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_THEME, startTheme, type ThemeFile } from '../../web/src/logic/theme.js';
import { Appearance } from '../../web/src/views/Appearance.js';
import { useMemoryLocalStorage } from './memoryStorage.js';

const localStorage = useMemoryLocalStorage();
const slate: ThemeFile = { name: 'Slate', description: 'Cool greys.', tokens: {}, schemes: { light: { color: { ink: '#123456' } }, dark: { color: { ink: '#abcdef' } } } };
const files: Record<string, unknown> = {
  '/themes/index.json': { default: 'survey', themes: ['survey', 'slate'] },
  '/themes/survey.json': DEFAULT_THEME,
  '/themes/slate.json': slate,
};
/** Paths whose next request is held open, and the held requests waiting to be let go. */
const held = new Set<string>();
const waiting: Array<() => void> = [];
const release = () => {
  for (const go of waiting.splice(0)) go();
};

beforeEach(() => {
  localStorage.clear();
  held.clear();
  document.getElementById('bif-theme')?.remove();
  delete document.documentElement.dataset.mode;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) => {
      if (held.has(path)) {
        held.delete(path);
        await new Promise<void>((go) => waiting.push(go));
      }
      const body = files[path];
      return body === undefined ? new Response('gone', { status: 404 }) : new Response(JSON.stringify(body));
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const styleText = () => document.getElementById('bif-theme')?.textContent ?? '';

async function pick(select: HTMLSelectElement, id: string) {
  await act(async () => {
    select.value = id;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

describe('Settings → Appearance', () => {
  it('lists the served themes by name and shows the one in use', async () => {
    render(<Appearance />);
    const select = (await screen.findByRole('combobox', { name: 'Theme' })) as HTMLSelectElement;
    await waitFor(() => expect([...select.options].map((o) => o.textContent)).toEqual(['Survey sheet', 'Slate']));
    expect(select.value).toBe('survey');
  });

  it('applies a picked theme at once and keeps the pick in this browser', async () => {
    render(<Appearance />);
    const select = (await screen.findByRole('combobox', { name: 'Theme' })) as HTMLSelectElement;
    await waitFor(() => expect(select.options).toHaveLength(2));
    await act(async () => {
      select.value = 'slate';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await waitFor(() => expect(styleText()).toContain('--color-ink: #123456;'));
    expect(localStorage.getItem('bif.theme')).toBe('slate');
    expect(screen.getByText('Cool greys.')).toBeTruthy();
  });

  it('switches the colour mode and marks the pressed button', async () => {
    render(<Appearance />);
    await act(async () => screen.getByRole('button', { name: 'Dark' }).click());
    expect(document.documentElement.dataset.mode).toBe('dark');
    expect(screen.getByRole('button', { name: 'Dark' }).getAttribute('aria-pressed')).toBe('true');
    expect(localStorage.getItem('bif.mode')).toBe('dark');
    await act(async () => screen.getByRole('button', { name: 'Follow the system' }).click());
    expect(document.documentElement.dataset.mode).toBeUndefined();
  });

  it('says so when a theme cannot be read, and keeps the one in use', async () => {
    files['/themes/broken.json'] = { name: 'Broken', tokens: { a: 'x; }' }, schemes: { light: {}, dark: {} } };
    files['/themes/index.json'] = { default: 'survey', themes: ['survey', 'broken'] };
    render(<Appearance />);
    const select = (await screen.findByRole('combobox', { name: 'Theme' })) as HTMLSelectElement;
    // A file the loader refuses is not offered.
    await waitFor(() => expect([...select.options].map((o) => o.value)).toContain('survey'));
    expect([...select.options].map((o) => o.value)).not.toContain('broken');
    files['/themes/index.json'] = { default: 'survey', themes: ['survey', 'slate'] };
    delete files['/themes/broken.json'];
  });

  it('a slow start-up answer never undoes the theme the owner picks meanwhile', async () => {
    // The start-up read of the theme picked before (a slow one) is held open.
    files['/themes/slow.json'] = { name: 'Slow', tokens: {}, schemes: { light: { color: { ink: '#0f0f0f' } }, dark: {} } };
    localStorage.setItem('bif.theme', 'slow');
    held.add('/themes/slow.json');
    const started = startTheme();
    render(<Appearance />);
    const select = (await screen.findByRole('combobox', { name: 'Theme' })) as HTMLSelectElement;
    await act(async () => {
      select.value = 'slate';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await waitFor(() => expect(styleText()).toContain('--color-ink: #123456;'));
    await act(async () => {
      release();
      await started;
    });
    expect(styleText()).toContain('--color-ink: #123456;');
    expect(document.documentElement.dataset.themeName).toBe('Slate');
    delete files['/themes/slow.json'];
  });

  it('of two overlapping picks, the later one is applied, saved and shown even when the earlier answers last', async () => {
    render(<Appearance />);
    const select = (await screen.findByRole('combobox', { name: 'Theme' })) as HTMLSelectElement;
    await waitFor(() => expect(select.options).toHaveLength(2));
    held.add('/themes/survey.json');
    await pick(select, 'survey');
    await pick(select, 'slate');
    await waitFor(() => expect(styleText()).toContain('--color-ink: #123456;'));
    await act(async () => {
      release();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(styleText()).toContain('--color-ink: #123456;');
    expect(localStorage.getItem('bif.theme')).toBe('slate');
    expect(select.value).toBe('slate');
  });

  it('shows the theme start-up applied, not a saved one that is gone', async () => {
    localStorage.setItem('bif.theme', 'removed');
    await startTheme();
    render(<Appearance />);
    const select = (await screen.findByRole('combobox', { name: 'Theme' })) as HTMLSelectElement;
    await waitFor(() => expect(select.options).toHaveLength(2));
    expect(select.value).toBe('survey');
  });

  it('a pick that finishes after Settings was left and opened again shows in the new picker', async () => {
    const first = render(<Appearance />);
    const select = (await screen.findByRole('combobox', { name: 'Theme' })) as HTMLSelectElement;
    await waitFor(() => expect(select.options).toHaveLength(2));
    await pick(select, 'survey');
    held.add('/themes/slate.json');
    await pick(select, 'slate');
    first.unmount();
    render(<Appearance />);
    const again = (await screen.findByRole('combobox', { name: 'Theme' })) as HTMLSelectElement;
    await waitFor(() => expect(again.options).toHaveLength(2));
    expect(again.value).toBe('survey');
    await act(async () => {
      release();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(again.value).toBe('slate');
    expect(localStorage.getItem('bif.theme')).toBe('slate');
  });

  it('a start-up fallback (the saved theme is gone) never undoes a pick made meanwhile', async () => {
    render(<Appearance />);
    const select = (await screen.findByRole('combobox', { name: 'Theme' })) as HTMLSelectElement;
    await waitFor(() => expect(select.options).toHaveLength(2));
    // Start-up finds the saved theme gone and reads the index for the default: that read is held open.
    localStorage.setItem('bif.theme', 'removed');
    held.add('/themes/index.json');
    const started = startTheme();
    await waitFor(() => expect(waiting).toHaveLength(1));
    await pick(select, 'slate');
    await waitFor(() => expect(styleText()).toContain('--color-ink: #123456;'));
    await act(async () => {
      release();
      await started;
    });
    expect(document.documentElement.dataset.themeName).toBe('Slate');
  });
});
