import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { AdminProvider } from './auth.jsx';
import { UiProvider } from './components/ui.jsx';
import App from './App.jsx';
// Bricolage Grotesque (titles, numbers) and Geist (text) are bundled with the app (no Google Fonts
// request); the browser downloads only the character sets a page uses.
import '@fontsource-variable/bricolage-grotesque';
import '@fontsource-variable/geist';
import './styles.css';
import { applyTheme } from './theme.js';
import { initMotion } from './motion.js';
import { initInstall } from './install.js';

applyTheme();
initMotion();
initInstall();

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <BrowserRouter>
      <UiProvider>
        <AdminProvider>
          <App />
        </AdminProvider>
      </UiProvider>
    </BrowserRouter>
  </StrictMode>,
);
