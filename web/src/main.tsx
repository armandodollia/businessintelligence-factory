import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { startTheme } from './logic/theme.js';
import { App } from './views/App.js';
import './views/styles.css';

// The built-in theme applies before the first paint; the served theme file follows (logic/theme.ts).
void startTheme();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
