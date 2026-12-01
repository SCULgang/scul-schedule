// Tests signing in with scul.org: goes to scul.org/graphql/sso, which sends the pilot back to
// /auth/callback (a copy of this page) with a signed assertion, then shows the name in it.
//
// This only reads the assertion. It doesn't check the signature, so the name isn't proof of who
// someone is. That's fine for showing it, but nothing may rely on it: the scheduler's API checks
// the signature before it trusts anyone.
const STATE = "schedule-sso-state";

/** What this page reads from the assertion. None of it has been checked. */
interface Claims {
  name?: string;
  aud?: string;
  iss?: string;
}

function element(id: string): HTMLElement {
  const found = document.getElementById(id);
  if (!found) throw new Error(`The page has no #${id}`);
  return found;
}

const message = element("message");

element("sign-in").addEventListener("click", () => {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const state = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  sessionStorage.setItem(STATE, state);
  location.assign(`https://scul.org/graphql/sso?${new URLSearchParams({ app: "schedule", state })}`);
});

/** What the assertion (a JWT) says. Callsigns can have any characters, so it's decoded as UTF-8. */
function readClaims(assertion: string): Claims {
  const base64 = (assertion.split(".")[1] ?? "").replace(/-/g, "+").replace(/_/g, "/");
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(bytes));
}

const params = new URLSearchParams(location.search);
const assertion = params.get("assertion");
if (assertion) {
  // Take it out of the address and the browser's history.
  history.replaceState(null, "", "/");
  const expected = sessionStorage.getItem(STATE);
  sessionStorage.removeItem(STATE);
  try {
    if (!expected || params.get("state") !== expected) {
      throw new Error("That sign-in didn't start in this tab.");
    }
    const { name, aud, iss } = readClaims(assertion);
    if (!name || aud !== "schedule" || iss !== "https://scul.org") {
      throw new Error("scul.org's reply wasn't what this page expected.");
    }
    message.textContent = `Signed in as ${name}`;
  } catch (e) {
    console.error(e);
    message.textContent = "Sign-in didn't work. Please try again.";
  }
}
