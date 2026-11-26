# Mozaik notes (from installed types, `node_modules/@mozaik-ai/core/dist/index.d.ts`)

**Version pinned: `@mozaik-ai/core@4.2.0` (exact).** `npm install @mozaik-ai/core` now pulls 5.x, which is a
different API (`initAgentModule`, `Loop`, breakpoints — no `defineRuntime`, `runLoop`, `SituationSpecification`).
The project spec is written against the v4 runtime API, so we pin 4.2.0. Do not upgrade without a port.

## Exports we use
| Export | Signature (4.2.0) |
|---|---|
| `defineRuntime<S extends RuntimeState>()` | → `{ initializeRuntime({ state, inferenceRunnerConfig?: { supportedModels?, runner? } }): RuntimeService<S>, resolveRuntime(), resolveParticipant(id), join(p), leave(p), sendMessage(msg, senderId), sendEvent(event, senderId), runLoop(agentId, message, inferenceInput, interceptionHandler?) }` |
| `RuntimeState` | abstract; `participants: Map`, `getParticipants()`. Subclass for app state. |
| `createAgent({ name, capabilities, instruction, tools, handlers })` | → `Agent` (`getId()`, `getManifest()`, `getTools()`, `getDeveloperMessage()`, `getMemory().getContext()`) |
| `createHuman({ name, capabilities, handlers })` | → `Human` (used for the client and the observer) |
| `SituationSpecification` | abstract `isSatisfiedBy({ event, participant }): boolean`; `.and/.or/.not` |
| `SituationHandler` | `{ specification, processor: { apply(ctx): void \| Promise<void> } }` |
| `SemanticEvent.create(type, producerId, payload)` | **3 args** in 4.2.0 (no date). `occurredAt` is set to now. |
| `Tool` / `FunctionTool` | `{ type: 'function', name, description, parameters (JSON schema), strict, invoke(args): Promise<any> }` |
| `InferenceRunner` | `{ run(input: InferenceInput): Promise<InferenceOutput>; stream(input): AsyncGenerator<SemanticEvent> }` |
| `InferenceInput` | `{ model, maxOutputTokens?, reasoningEffort?, tools?, streaming?, structuredOutput?, context: ModelContext }` |
| `InferenceOutput` | `{ items: (FunctionCallItem \| ReasoningItem \| ModelMessageItem)[], tokenUsage: TokenUsage \| undefined, rowResponse }` (sic: `rowResponse`) |
| `FunctionCallItem.rehydrate({ callId, name, args })` | `args` is a JSON **string** |
| `ModelMessageItem.rehydrate({ text })` | assistant message, ends the loop |
| `FunctionCallOutputItem` | `.callId`, `.output.text` |
| `ModelContext.create()`, `.addContextItem(item)`, `.getItems()` | **mutates in place** and returns `this` |
| `DeveloperMessageItem.create(text)`, `UserMessageItem.create(text)` | |
| `supportedModels: GenerativeModel[]` | includes `deepseek-v4-flash`, `deepseek-v4-pro` with `OpenAIChatCompletions` endpoints (env `OPENAI_API_KEY`/`OPENAI_BASE_URL`) |
| `OpenAIChatCompletions(mapper?, { baseURL?, apiKey?, extraBody? })` | used for DeepSeek in live mode with explicit baseURL |
| `TokenUsage` | `inputTokens`, `outputTokens`, `totalTokens` |

## Behaviour observed in the compiled source (relevant to design)
- `defineRuntime()` keeps the runtime in a closure → every call gives an **independent runtime**. We create one per
  report session/test (`createKasicaRuntime()`), so tests are isolated.
- `publish` fans out synchronously to every participant; `processor.apply` is **not awaited**.
- `runLoop` starts `AgentLoop.run(...)` without awaiting and **without catching**: an error thrown by the inference
  runner becomes an unhandled rejection. Our runner wrapper therefore catches, publishes `agent.error`, and ends the
  loop with a model message instead of throwing into the loop.
- Only the **first** `function_call` item of an inference output is executed; each tool call = one more inference.
- The loop events (`inference.started`, `function_call.completed`, `model.answer`, …) are published with
  `producerId = agentId` and `payload.loopId`.
- Every loop creates a Mozaik Cloud client (`@mozaik-ai/cloud-sdk`), which reads `MOZAIK_API_KEY`/`MOZAIK_PROJECT_KEY`
  from `process.env` or `.env`. In mock mode we set both to `''` in-process so nothing leaves the machine; we also
  filter its "no API key" warning from the console.
- DeepSeek models: `supportsStructuredOutput: false` → agents return results through submit tools.
