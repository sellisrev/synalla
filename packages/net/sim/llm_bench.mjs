// Throughput of the `sim` model: N concurrent short agent decisions. Usage: node llm_bench.mjs <n> [model]
const n = Number(process.argv[2] ?? 8), model = process.argv[3] ?? 'sim';
const ask = i => fetch('http://127.0.0.1:9090/v1/chat/completions', { method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ model, max_tokens: 1200, messages: [{ role: 'user', content: `Member ${i}: a neighbour asks for help repairing a bike. You can lend a pump or fix brakes on Saturday. Reply in JSON {"offer": "...", "why": "..."} only.` }] }) })
  .then(r => r.json());
const t0 = Date.now();
const rs = await Promise.all(Array.from({ length: n }, (_, i) => ask(i)));
const s = (Date.now() - t0) / 1000;
const toks = rs.reduce((a, r) => a + (r.usage?.completion_tokens ?? 0), 0);
console.log(JSON.stringify({ n, model, seconds: s.toFixed(1), completionTokens: toks, aggTokPerS: (toks / s).toFixed(1), sample: rs[0].choices?.[0]?.message?.content?.slice(0, 160) }));
