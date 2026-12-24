// Plain fetch wrapper for optional Gemini tool-calling support answers.
// The API key is only sent in this request header and is never logged.

const MAX_TURNS = 4;
const TURN_MS = 3500;

function gemini({ apiKey, models, url = 'https://generativelanguage.googleapis.com' }) {
  async function nextSteps(body, signal) {
    const res = await fetch(`${url}/v1beta/interactions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify(body),
      signal: AbortSignal.any([signal, AbortSignal.timeout(TURN_MS)]),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`HTTP ${res.status} ${text.slice(0, 200)}`);
    }
    return (await res.json()).steps ?? [];
  }

  async function converse(model, conversation) {
    const { system, prompt, tools, runTool, signal } = conversation;
    const input = [{ type: 'user_input', content: [{ type: 'text', text: prompt }] }];
    for (let turn = 1; turn <= MAX_TURNS; turn++) {
      const steps = await nextSteps(
        {
          model,
          store: false,
          system_instruction: system,
          ...(tools.length && { tools: tools.map((t) => ({ type: 'function', ...t })) }),
          generation_config: { thinking_level: 'low' },
          input,
        },
        signal
      );
      const calls = steps.filter((s) => s.type === 'function_call');
      if (!calls.length) {
        return steps
          .flatMap((s) => (s.type === 'model_output' ? (s.content ?? []) : []))
          .map((c) => c.text ?? '')
          .join('')
          .trim();
      }
      if (calls.length > MAX_TURNS) throw new Error('Asked for too many tools at once');
      const results = await Promise.all(
        calls.map(async ({ id, name, arguments: args }) => ({
          type: 'function_result',
          call_id: id,
          name,
          result: [
            {
              type: 'text',
              text: JSON.stringify(await runTool(name, args ?? {})),
            },
          ],
        }))
      );
      input.push(...steps, ...results);
    }
    throw new Error('Kept asking for tools');
  }

  return async (conversation) => {
    for (const model of models) {
      try {
        return await converse(model, conversation);
      } catch (err) {
        // Keep keys and prompts out of logs.
        console.error(`Support AI, ${model}:`, err?.name ?? 'Error');
        if (conversation.signal.aborted) break;
      }
    }
    throw new Error('No model answered');
  };
}

module.exports = { gemini };
