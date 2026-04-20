import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';

// Compatibility layer for libraries that expect Node globals
if (typeof window !== 'undefined') {
  // @ts-ignore
  window.global = window;
  if (!window.process) {
    // @ts-ignore
    window.process = { env: {}, browser: true };
  }
}
// Prevent libraries from accidentally overwriting window.fetch if they think global === window
try {
  if (typeof window !== 'undefined' && !window.fetch) {
    // This is just a dummy to satisfy some old checks, though fetch usually exists
  }
} catch (e) {}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
