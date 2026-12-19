import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App';
import { voiceController } from './services/voiceController';

// Initialize socket/session bootstrap once per app load (outside React StrictMode double-effects).
void voiceController.bootstrap();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
