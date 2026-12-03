import { createRoot } from "react-dom/client";
import { App } from "./App";
import { takeAssertion } from "./lib/auth";
import { rememberShared } from "./lib/share";
import "./styles.css";

// A shared link's launch window waits while the pilot signs in.
rememberShared();

// Once per page load, outside React, because an assertion only works once.
let assertion: string | null = null;
let problem: string | null = null;
try {
  assertion = takeAssertion();
} catch (e) {
  problem = (e as Error).message;
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<App assertion={assertion} problem={problem} />);
