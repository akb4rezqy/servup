import type Anthropic from "@anthropic-ai/sdk";
import {
  answerTooLong,
  CopilotHttpError,
  providerErrorFrom,
  scrubSecret,
  type ChatTurn,
  type ProviderConfig,
} from "./copilot";

// Thinking counts against this limit, so it is far above a normal answer.
const MAX_CLAUDE_TOKENS = 16000;
const LOOKUP_TIMEOUT_MS = 15 * 1000;

// Loaded on first use: panels that never talk to Claude do not pay for the
// SDK in memory.
async function connect(config: ProviderConfig) {
  const { default: Sdk } = await import("@anthropic-ai/sdk");
  const client = new Sdk({
    apiKey: config.apiKey,
    // Never pick up credentials from the environment of the Servup process.
    authToken: null,
    baseURL: config.baseUrl,
  });
  return { Sdk, client };
}

function toHttpError(Sdk: typeof Anthropic, err: unknown, config: ProviderConfig): unknown {
  if (err instanceof Sdk.APIUserAbortError) return err;
  if (err instanceof Sdk.APIConnectionError) {
    return new CopilotHttpError(
      502,
      `Could not reach Claude at ${config.baseUrl}: ${scrubSecret(err.message, config.apiKey)}`,
    );
  }
  if (err instanceof Sdk.APIError) {
    // An error event in the middle of a stream has no HTTP status.
    return typeof err.status === "number"
      ? providerErrorFrom(err.status, err.message, config.apiKey)
      : new CopilotHttpError(
          502,
          `Claude reported an error: ${scrubSecret(err.message, config.apiKey).slice(0, 300)}`,
        );
  }
  return err;
}

export async function listClaudeModels(config: ProviderConfig): Promise<string[]> {
  const { Sdk, client } = await connect(config);
  try {
    const ids: string[] = [];
    for await (const model of client.models.list({}, { timeout: LOOKUP_TIMEOUT_MS })) {
      ids.push(model.id);
    }
    return ids;
  } catch (err) {
    throw toHttpError(Sdk, err, config);
  }
}

// Looking the model up proves the key and the name without paying for tokens.
export async function testClaude(config: ProviderConfig): Promise<void> {
  const { Sdk, client } = await connect(config);
  try {
    await client.models.retrieve(config.model, {}, { timeout: LOOKUP_TIMEOUT_MS });
  } catch (err) {
    throw toHttpError(Sdk, err, config);
  }
}

// The Messages API takes the system prompt separately, starts with a user
// turn, and must not end with an assistant turn.
function toMessages(turns: ChatTurn[]) {
  const system = turns
    .filter((turn) => turn.role === "system")
    .map((turn) => turn.content)
    .join("\n\n");
  const messages = turns.flatMap((turn) =>
    turn.role === "system" ? [] : [{ role: turn.role, content: turn.content }],
  );
  while (messages[0]?.role === "assistant") messages.shift();
  if (messages.at(-1)?.role !== "user") {
    messages.push({ role: "user", content: "Continue." });
  }
  return { system, messages };
}

export async function streamClaude(
  config: ProviderConfig,
  turns: ChatTurn[],
  signal: AbortSignal,
  onDelta: (text: string) => void,
): Promise<string> {
  const { Sdk, client } = await connect(config);
  try {
    const stream = client.messages.stream(
      { model: config.model, max_tokens: MAX_CLAUDE_TOKENS, ...toMessages(turns) },
      { signal },
    );
    let full = "";
    stream.on("text", (delta) => {
      full += delta;
      onDelta(delta);
    });
    const message = await stream.finalMessage();
    if (message.stop_reason === "refusal") {
      throw new CopilotHttpError(
        502,
        "Claude declined to answer this. Rephrase the question or pick another model.",
      );
    }
    // Anything but a normal end means the text may stop half way.
    if (message.stop_reason !== "end_turn") throw answerTooLong();
    return full;
  } catch (err) {
    throw toHttpError(Sdk, err, config);
  }
}
