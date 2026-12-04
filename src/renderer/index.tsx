import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { applyTheme, initialTheme, startHeadingLabels } from './theme';

applyTheme(initialTheme());
startHeadingLabels();
createRoot(document.getElementById('root')!).render(<App />);
