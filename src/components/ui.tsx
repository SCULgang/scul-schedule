import { type ReactNode, useState } from "react";

export function Notice({ error, warning, children }: { error?: boolean; warning?: boolean; children: ReactNode }) {
  return (
    <p role={error ? "alert" : "status"} className={error ? "notice error" : warning ? "notice warning" : "notice"}>
      {children}
    </p>
  );
}

/** Runs something with a busy flag, keeping any error's message. Resolves to whether it worked. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run };
}
