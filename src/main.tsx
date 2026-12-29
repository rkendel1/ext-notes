import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { FeltKitProvider } from "@feltdb/feltkit/react";
import { App } from "./App";
import { instanceClient } from "./host";
import "./styles.css";

// The app works without a FeltKit instance (local-first). When there is one, its client is provided for the archive.
const client = instanceClient();
const app = <App instance={Boolean(client)} />;
createRoot(document.getElementById("root")!).render(<StrictMode>{client ? <FeltKitProvider client={client}>{app}</FeltKitProvider> : app}</StrictMode>);
