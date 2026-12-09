import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { applyTheme, initialTheme, startHeadingLabels } from './theme';
import { applyLocale, initialLocale } from './i18n';

applyTheme(initialTheme());
applyLocale(initialLocale());
startHeadingLabels();
createRoot(document.getElementById('root')!).render(<App />);
