import React from "react";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import "./styles/swiss.css";
import { App } from "./App.js";
import { hasFiles } from "./lib/uploads.js";

// A file that is dropped where nothing takes it would open in place of the app.
for (const type of ["dragover", "drop"] as const) {
  window.addEventListener(type, (e) => {
    if (e.defaultPrevented || !hasFiles(e) || (e.target as Element).closest?.(`[contenteditable="true"], input`)) return;
    e.preventDefault();
    e.dataTransfer!.dropEffect = "none";
  });
}

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
