import { defineAgent } from "eve";
import { feltkitControl, feltkitSessionModel } from "@feltdb/feltkit/agent";

// "Ask EVE about this": investigates a passage a person selected in a meeting transcript. It runs on the person's
// FeltKit instance, never in the extension. It has no shell, sandbox or web tools of its own: it searches through the
// instance's AppPort Search (research_search) and reports through research_answer, both application capabilities.
//
// Its model is the one the person lends for the session from the extension, with their own key, which this process
// never holds: FeltKit calls the provider for it (feltkitSessionModel, the declaration's sessionModels). No model
// lent, no answer: nothing falls back to another key.
export default defineAgent({
  model: feltkitSessionModel(),
  defaultTools: false,
  control: feltkitControl(),
  experimental: { workflow: { world: "@appport/eve-world-feltdb", retention: "default" } },
});
