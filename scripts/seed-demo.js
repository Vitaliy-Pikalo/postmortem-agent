/**
 * Seeds the Postmortem Agent demo scenario on your own Atlassian site.
 *
 * How to run: open https://<your-site>.atlassian.net/jira while signed in,
 * open the browser dev tools console, paste this whole file and press Enter.
 * It uses your own session, so nothing here contains credentials.
 *
 * Creates, in project PROJECT and Confluence space SPACE:
 *   - a runbook page "Runbook: checkout-api latency" (skipped if it exists)
 *   - a deploy Task and a root-cause Bug
 *   - an open, Critical "[System] Incident" with a timestamped comment log,
 *     linked to both. Resolve it on camera to start the demo.
 */
(async () => {
  const PROJECT = 'ENGS';
  const SPACE = 'ENGS';

  const H = { Accept: 'application/json', 'Content-Type': 'application/json', 'X-Atlassian-Token': 'no-check' };
  const call = async (url, options = {}) => {
    const res = await fetch(url, { headers: H, ...options });
    const text = await res.text();
    const body = text ? JSON.parse(text) : {};
    if (!res.ok) throw new Error(`${options.method ?? 'GET'} ${url} -> ${res.status}: ${text.slice(0, 300)}`);
    return body;
  };
  const doc = (...paragraphs) => ({
    type: 'doc',
    version: 1,
    content: paragraphs.map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] })),
  });

  // ---- Confluence runbook
  const space = (await call(`/wiki/api/v2/spaces?keys=${SPACE}`)).results[0];
  const title = 'Runbook: checkout-api latency';
  const existing = await call(`/wiki/api/v2/pages?space-id=${space.id}&title=${encodeURIComponent(title)}&limit=1`);
  if (!existing.results.length) {
    await call('/wiki/api/v2/pages', {
      method: 'POST',
      body: JSON.stringify({
        spaceId: space.id,
        status: 'current',
        title,
        body: {
          representation: 'storage',
          value:
            '<p>Owner: Payments Platform on-call. Service: <code>checkout-api</code> (Kubernetes, 12 pods, PostgreSQL <code>orders</code> DB).</p>' +
            '<h2>Symptoms</h2><ul><li>p99 latency on <code>POST /checkout</code> above 1.5 s for 5 min (alert <code>checkout-api-latency-p99</code>)</li><li>DB CPU above 85% on <code>orders-primary</code></li><li>Rising 504s from the API gateway</li></ul>' +
            '<h2>Triage</h2><ol><li>If a deploy landed in the last hour, roll back first: <code>kubectl rollout undo deploy/checkout-api -n payments</code></li><li>Check slow queries in <code>pg_stat_statements</code>.</li><li>If the connection pool is saturated, scale to 20 replicas.</li></ol>' +
            '<h2>Escalation</h2><p>Page the Payments Platform secondary after 15 minutes without mitigation. Customer impact above 10 minutes needs a status page update.</p>',
        },
      }),
    });
  }

  // ---- Jira issues
  const types = (await call(`/rest/api/3/issue/createmeta/${PROJECT}/issuetypes?maxResults=50`)).issueTypes;
  const typeId = (name) => types.find((t) => t.name === name)?.id;
  const create = async (fields) =>
    (await call('/rest/api/3/issue', { method: 'POST', body: JSON.stringify({ fields: { project: { key: PROJECT }, ...fields } }) })).key;

  const deploy = await create({
    issuetype: { id: typeId('Task') },
    summary: 'Deploy checkout-api 2026.12.09-1: order history query refactor',
    description: doc(
      'Release 2026.12.09-1 for checkout-api. Moves the order-history lookup into the checkout path; new query on orders.customer_id.',
      'Rollout: 100% at 13:55 UTC. Load test skipped: staging dataset is 2% of production size.',
    ),
  });
  const bug = await create({
    issuetype: { id: typeId('Bug') },
    summary: 'Missing index on orders.customer_id causes full table scan in checkout',
    description: doc(
      'The query added in 2026.12.09-1 filters orders by customer_id, which has no index, so each checkout scans ~48M rows.',
      'Fix: CREATE INDEX CONCURRENTLY idx_orders_customer_id ON orders (customer_id);',
    ),
  });

  const priorities = (await call('/rest/api/3/priority/search?maxResults=50')).values.map((p) => p.name);
  const priority = ['Critical', 'Highest', 'High'].find((n) => priorities.includes(n));
  const incident = await create({
    issuetype: { id: typeId('[System] Incident') },
    summary: 'API latency spike: checkout-api p99 above 4 s, checkout failures',
    ...(priority ? { priority: { name: priority } } : {}),
    description: doc(
      'Alert checkout-api-latency-p99 fired. p99 on POST /checkout rose from 320 ms to 4.2 s; the API gateway returns 504s on about 18% of checkout requests.',
      'Customer impact: users cannot complete purchases on web and mobile. Started shortly after deploy 2026.12.09-1.',
    ),
  });

  for (const other of [deploy, bug]) {
    await call('/rest/api/3/issueLink', {
      method: 'POST',
      body: JSON.stringify({ type: { name: 'Relates' }, inwardIssue: { key: other }, outwardIssue: { key: incident } }),
    });
  }

  const log = [
    '14:02 UTC – Alert checkout-api-latency-p99 fired (p99 1.9 s). On-call engineer acknowledged and opened this incident.',
    '14:06 UTC – p99 now 4.2 s, gateway 504 rate 18%. orders-primary DB CPU at 97%. #deploys shows checkout-api 2026.12.09-1 rolled out at 13:55 UTC.',
    '14:09 UTC – Following "Runbook: checkout-api latency": rolled back checkout-api to 2026.12.08-3. Status page updated: "Degraded checkout".',
    '14:14 UTC – Rollback complete. p99 back to 380 ms, 504s at 0.2%. DB CPU 41%. Mitigated.',
    `14:31 UTC – pg_stat_statements shows the new order-history query doing a sequential scan on orders (~48M rows) on every checkout: no index on orders.customer_id. Bug filed as ${bug}.`,
    '14:48 UTC – Index created concurrently. Re-deployed 2026.12.09-1 behind a 10% canary: p99 stable at 340 ms. Rolled to 100%.',
    '14:55 UTC – Stable for 30 min. Status page resolved. Customer impact about 12 minutes (14:02 to 14:14 UTC). Ready to resolve.',
  ];
  for (const line of log) {
    await call(`/rest/api/3/issue/${incident}/comment`, { method: 'POST', body: JSON.stringify({ body: doc(line) }) });
  }

  console.log(`Seeded ${incident} (incident), ${deploy} (deploy), ${bug} (bug) and the runbook in ${SPACE}.`);
})().catch((err) => console.error('Seeding failed:', err));
