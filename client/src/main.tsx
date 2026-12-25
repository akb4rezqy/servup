import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
// Geist Sans + Geist Mono, self-hosted via Fontsource so the panel works offline.
import '@fontsource-variable/geist/wght.css';
import '@fontsource-variable/geist-mono/wght.css';
import './styles.css';

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Missing #root element in index.html');
}

createRoot(rootElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
