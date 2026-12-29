import { createTextGeneratorModelAtoms } from "@t3tools/client-runtime/text-generators";

import { serverEnvironment } from "../../state/server.ts";

export const textGeneratorModels = createTextGeneratorModelAtoms(
  serverEnvironment.listTextGeneratorModels,
);
