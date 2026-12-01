import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import './theme-dunkel.css';
import './theme-marmor.css';
import './theme-gletscher.css';
import './theme-glas.css';
import App from './App';
import { darstellungAnwenden, nullBetraegeNeutral, schriftAnwenden } from './lib/theme';

darstellungAnwenden();
schriftAnwenden();
nullBetraegeNeutral();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
