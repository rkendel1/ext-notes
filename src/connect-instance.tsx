/**
 * Connect the extension to the person's FeltKit instance, from the side panel: the address (filled in when this build
 * already knows its instance), and one button. The instance's own page opens in Chrome's sign-in window; the person
 * approves there once (FeltKit's extension pairing); the panel then reloads, connected. No options page, no token.
 */
import { useState } from "react";
import { isExtension } from "./host";

declare const chrome: any;

export function ConnectInstance({ why, onConnected }: { why: string; onConnected?: (token: string) => void }) {
  const known = (globalThis as { __feltkitExtension?: { url: string | null } }).__feltkitExtension?.url ?? "";
  const [address, setAddress] = useState(known || "http://localhost:3000");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  if (!isExtension) return <p className="small">{why}</p>;
  const pair = async () => {
    setBusy(true); setProblem(null);
    try {
      const { pairWithInstance } = await import("@feltdb/feltkit/extension/connect");
      const paired = await pairWithInstance(chrome, { instance: address, expectedApplication: "felt-transcribe" });
      // The instance this page already talks to: its session takes effect now, and what was asked goes on. Another
      // instance: the page reloads connected to it (FeltKit's extension host).
      if (known && new URL(known).origin === paired.instance && onConnected) { setBusy(false); onConnected(paired.token); }
      else location.reload();
    } catch (e) {
      setProblem((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <div data-testid="connect-instance">
      <p className="small" style={{ marginTop: 0 }}>{why}</p>
      <div className="row">
        <input type="url" className="grow" value={address} onChange={(e) => setAddress(e.target.value)} aria-label="Your FeltKit instance" placeholder="https://your-instance.example.com" />
        <button className="btn primary" disabled={busy || !address.trim()} onClick={() => void pair()}>{busy ? "Approve in the window…" : "Connect"}</button>
      </div>
      <p className="small muted">Your instance asks you to approve this extension once, in its own window. Nothing to copy.</p>
      {problem ? <p className="small error" role="alert">{problem}</p> : null}
    </div>
  );
}
