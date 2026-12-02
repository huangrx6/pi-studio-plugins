import React from 'react';
import { createRoot } from 'react-dom/client';
import '@xyflow/react/dist/style.css';
import './styles.css';
import { WorkflowApp } from './WorkflowApp';

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <WorkflowApp />
  </React.StrictMode>,
);
