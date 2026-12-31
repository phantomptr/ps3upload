import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import { loadLanguage } from "./language";
import { applyTextSize } from "./textSize";

applyTextSize();

// The words come first: the screens read them while they are made.
void loadLanguage()
  .then(async () => (location.pathname === "/pad" ? (await import("./PadApp")).PadApp : (await import("./App")).App))
  .then((App) =>
    createRoot(document.getElementById("root")!).render(
      <StrictMode>
        <App />
      </StrictMode>,
    ),
  );
