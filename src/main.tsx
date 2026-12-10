import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import './theme-dunkel.css';
import './theme-marmor.css';
import './theme-gletscher.css';
import './theme-glas.css';
import './knopf-icons.css';
import App from './App';
import { knopfIconsStarten } from './lib/knopfInfo';
import { darstellungAnwenden, nullBetraegeNeutral, schriftAnwenden } from './lib/theme';

darstellungAnwenden();
schriftAnwenden();
nullBetraegeNeutral();
knopfIconsStarten();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
