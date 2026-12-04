const BASE = "https://www.seraphmedia.com.ng/api/v1/tracks";
const LIMIT = 50;
const CONCURRENCY = Number(process.argv[2] || 8);

async function page(n) {
  const url = BASE + "?page=" + n + "&limit=" + LIMIT;
  const started = Date.now();
  const res = await fetch(url, { headers: { Accept: "application/json" } });
  const ms = Date.now() - started;
  if (!res.ok) return { n, status: res.status, ms, count: 0 };
  const json = await res.json();
  return { n, status: res.status, ms, count: (json.data || []).length, total: json.total };
}

(async () => {
  const t0 = Date.now();
  const first = await page(1);
  const total = first.total || 0;
  const pages = Math.ceil(total / LIMIT);
  const results = [first];
  const queue = [];
  for (let i = 2; i <= pages; i++) queue.push(i);

  async function worker() {
    while (queue.length) {
      const n = queue.shift();
      try {
        results.push(await page(n));
      } catch (err) {
        results.push({ n, status: "ERR:" + err.message, ms: 0, count: 0 });
      }
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  const wall = Date.now() - t0;
  const ok = results.filter((r) => r.status === 200);
  const tracks = ok.reduce((sum, r) => sum + r.count, 0);
  const limited = results.filter((r) => r.status === 429 || r.status === 403);
  const lat = ok.map((r) => r.ms).sort((a, b) => a - b);
  console.log(JSON.stringify({
    concurrency: CONCURRENCY,
    pages_requested: pages,
    wall_ms: wall,
    ok_pages: ok.length,
    tracks,
    total_reported: total,
    rate_limited: limited.length,
    p50_ms: lat[Math.floor(lat.length * 0.5)],
    p95_ms: lat[Math.floor(lat.length * 0.95)],
    max_ms: lat[lat.length - 1],
    non200: results.filter((r) => r.status !== 200).slice(0, 5)
  }, null, 1));
})();
