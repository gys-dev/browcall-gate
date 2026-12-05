import { StrictMode } from 'react';
import * as ReactDOM from 'react-dom/client';
import { OptionsApp } from './options-ui/OptionsApp';

const root = ReactDOM.createRoot(
  document.getElementById('root') as HTMLElement,
);

root.render(
  <StrictMode>
    <OptionsApp />
  </StrictMode>,
);
