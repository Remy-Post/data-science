// Entry point: loads the fonts and the five viewport stylesheets, then mounts <App />.

// The fonts are fontsource packages that Vite bundles with the site (latin subset only), so the page asks no
// third-party host for them.
import "@fontsource/newsreader/latin-400.css";
import "@fontsource/newsreader/latin-600.css";
import "@fontsource/ibm-plex-sans/latin-400.css";
import "@fontsource/ibm-plex-sans/latin-500.css";
import "@fontsource/ibm-plex-sans/latin-600.css";
import "@fontsource/ibm-plex-mono/latin-400.css";
import "@fontsource/ibm-plex-mono/latin-500.css";
// Mobile first: phone.css is the base and has no width query; tablet (600px), laptop (1024px), desktop
// (1440px) and tv (2200px) each add a min-width layer. Import order is cascade order, so a wider file
// overrides a narrower one at equal specificity: keep it phone to tv.
import "./styles/phone.css";
import "./styles/tablet.css";
import "./styles/laptop.css";
import "./styles/desktop.css";
import "./styles/tv.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";

const root = document.getElementById("root");
if (root) {
  // StrictMode runs effects twice in development, so the data hooks (useSnapshot) must cope with a repeated mount.
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
