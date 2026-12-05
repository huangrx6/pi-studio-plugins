import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../shared/typography.css';
import '../shared/icon-sizes.css';
import './styles.css';
import { PptStudioApp } from './PptStudioApp';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <PptStudioApp />
  </StrictMode>,
);
