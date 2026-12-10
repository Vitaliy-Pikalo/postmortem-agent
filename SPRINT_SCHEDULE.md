# Postmortem Agent — Sprint Schedule (Codegeist 2026)

Deadline: Dec 22, 2026, 12:00pm EST (3h buffer before 3:00pm EST / 12:00pm PST close).
Demo site: https://one-atlas-ecvm.atlassian.net (Forge demo site, Rovo included, 90-day expiry).
Forge app id: bc7195a4-6de9-411a-a9d5-85c0fc6a6284 · environment: development.

| Day | Dates | Phase | Objective | Status |
|---|---|---|---|---|
| 1 | Dec 10–11 | 0. Setup | Node 24 + Forge CLI, forge login, demo site, scaffold rovo-agent-rovo, deploy + install (Jira + Confluence), agent responds in Rovo chat | COMPLETED (Dec 10, verified via forge logs) |
| 2 | Dec 12–14 | 1. Context gathering | Read incident ticket, comments, changelog, linked issues; search related Confluence pages | COMPLETED (Dec 10, verified on ITS-6258: 5 comments, 6 changelog entries, 5 Confluence pages) |
| 3 | Dec 14–16 | 2. Postmortem generation | Rovo agent + action creates Confluence page from template (light days — finals) | COMPLETED (Dec 10, ITS-6258 → ITO page 3899394) |
| 4 | Dec 17–18 | 3. Action items | Create Jira follow-up tickets, link back to the incident | COMPLETED (Dec 10, ITS-6265..6267 linked to ITS-6258, page + comment updated) |
| 5 | Dec 18–19 | 4. Trigger + polish | Auto-run on resolve (Jira event), UI polish, seeded demo data | COMPLETED (Dec 10: resolve nudge trigger, ENGS-32 demo incident + runbook, README) |
| 6 | Dec 19 | 5. MCP (stretch) | Expose MCP server for bonus prize | DEPLOYED (Dec 10, rovo:mcp with 4 tools; external client test pending) |
| 7 | Dec 20–21 | 6. Ship assets | Demo video, README, install link, Devpost form | IN PROGRESS (README + prod deploy + submission kit done; link, video, form left) |
| 8 | Dec 22 | 7. Submit | Submit by noon EST | TODO |

## Rules
- Scope lock: no new features after Dec 19.
- No Forge LLM calls — all AI reasoning goes through Rovo.
- Every phase ends with something visible on screen.
- Credentials (forge login, API tokens) are handled by Vitaliy only.
- Postmortem template sections: Summary, Impact, Timeline, Root Cause, What Went Well, What Went Wrong, Action Items.
