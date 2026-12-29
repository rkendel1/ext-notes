import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { FeltKitProvider } from "@feltdb/feltkit/react";
import { api } from "../feltkit/_generated/api";
import { App } from "./App";
import { appClient, instanceClient } from "./host";
import { useAppClient } from "./store/db";
import { migrateLegacy } from "./store/legacy";
import "./styles.css";

const root = createRoot(document.getElementById("root")!);
const ready = appClient();
useAppClient(ready);
ready.then(
  async (client) => {
    // Meetings kept by versions before the FeltKit data model, copied into the application once (kept in place too).
    const MIGRATED = "migratedLegacyStore";
    await migrateLegacy(
      (args) => client.mutation(api.meetings.importCopy, args as never),
      async () => Boolean((await client.query(api.preferences.get, {}))[MIGRATED]),
      async () => { const values = await client.query(api.preferences.get, {}); await client.mutation(api.preferences.set, { values: { ...values, [MIGRATED]: true } }); },
    ).catch((e) => console.warn("Copying earlier transcripts failed; they are still in this browser:", e));
    const instance = instanceClient();
    root.render(<StrictMode><FeltKitProvider client={client}><App instance={instance} /></FeltKitProvider></StrictMode>);
  },
  (e) => root.render(<div className="notice error" role="alert">The application could not start in this browser: {(e as Error).message}</div>),
);
