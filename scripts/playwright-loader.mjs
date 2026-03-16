import { pathToFileURL } from "node:url";

const playwrightUrl = pathToFileURL(
  "D:/Work/Texas_poker/node_modules/playwright/index.mjs"
).href;

export async function resolve(specifier, context, defaultResolve) {
  if (specifier === "playwright") {
    return { url: playwrightUrl, shortCircuit: true };
  }
  return defaultResolve(specifier, context, defaultResolve);
}
