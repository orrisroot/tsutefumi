import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import { App } from "./App";
import { AppErrorBoundary } from "./components/ErrorBoundary";
import { I18nProvider } from "./i18n";

const rootEl = document.getElementById("root");
if (!rootEl) {
  throw new Error("Root element '#root' was not found.");
}

createRoot(rootEl).render(
  <StrictMode>
    <I18nProvider>
      <AppErrorBoundary>
        <App />
      </AppErrorBoundary>
    </I18nProvider>
  </StrictMode>,
);
