import { z } from "zod";
import { resolveEndpoint, type ProviderOptions } from "./endpoint.js";
import { createDeadline, expectShape, readJson, send } from "./http.js";

const modelList = z.looseObject({ data: z.array(z.looseObject({ id: z.string() })) });

/** The model ids the server reports at GET /models. */
export async function listModels(
  options: Omit<ProviderOptions, "model">,
  signal?: AbortSignal,
): Promise<string[]> {
  const endpoint = resolveEndpoint(options);
  const deadline = createDeadline(Math.min(endpoint.timeoutMs, 20_000), signal);
  try {
    const response = await send(endpoint, "/models", deadline);
    const list = expectShape(modelList, await readJson(response, endpoint, deadline));
    return list.data.map((model) => model.id).sort();
  } finally {
    deadline.clear();
  }
}
