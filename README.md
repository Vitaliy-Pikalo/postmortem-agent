# Postmortem Agent

A Rovo agent that turns a resolved Jira incident into a **blameless postmortem** in Confluence and **follow-up tickets** in Jira, in one conversation.

Built on Atlassian Forge for [Codegeist 2026](https://codegeist2026.devpost.com) (Apps for Software Teams · Best Agents).

## Why

Postmortems are where teams learn from incidents, and they are the first thing skipped when everyone is tired. The facts already exist across a Jira ticket, its comments, its linked issues and a few runbooks; the work is collecting and structuring them. Postmortem Agent does the collecting so engineers can spend their time on the analysis.

## What it does

1. **Nudges on resolve.** When an incident is resolved, the app comments once on the ticket suggesting a postmortem.
2. **Gathers context.** Pulls the incident's facts, description, comments, status changes, linked issues and related Confluence pages (e.g. runbooks) into one timeline.
3. **Drafts the postmortem.** Rovo writes Summary, Impact, Timeline, Root Cause, What Went Well, What Went Wrong and Action Items. You review it on a confirmation card before anything is written.
4. **Creates the page.** A Confluence page with a facts table filled from Jira (priority, start, resolution, time to resolve), so metadata is never made up by the model.
5. **Creates follow-ups.** One Jira ticket per action item, linked to the incident, listed on the page and summarised in an incident comment. Re-runs skip items that already exist.

## Architecture

```mermaid
flowchart LR
    U[Engineer in Rovo chat] --> A[Postmortem Agent<br/>rovo:agent]
    T[Jira: incident resolved] -->|avi:jira:updated:issue| N[onIssueUpdated<br/>nudge comment, once]
    A -->|GET| C[get-incident-context]
    A -->|GET| S[list-confluence-spaces]
    A -->|CREATE, confirm card| P[create-postmortem-page]
    A -->|CREATE, confirm card| F[create-action-items]
    C --> J[(Jira REST v3<br/>issue, comments, changelog, links)]
    C --> CS[(Confluence search<br/>related pages)]
    P --> CV2[(Confluence REST v2<br/>pages)]
    F --> J
    F --> CV2
    M[External MCP client<br/>Claude, Cursor, Rovo Studio] -->|rovo:mcp tools| C
    M --> S
    M --> P
    M --> F
```

| Piece | File | Notes |
|---|---|---|
| Agent prompt + actions | `manifest.yml` | Workflow, blameless rules, section formats |
| Action handlers | `src/index.ts` | One exported function per Rovo action |
| Product API calls | `src/products.ts` | All `asUser()`, so results respect the chatting user's permissions |
| Resolve trigger | `src/trigger.ts` | Runs `asApp()`; issue property makes it once-only |
| Pure logic | `src/lib/*.ts` | ADF → text, timeline, CQL, storage-format rendering, action-item parsing |
| Tests | `test/*.test.ts` | Vitest, 41 tests |

**Design choices**

- **Human in the loop.** Writes happen only through Rovo `CREATE` actions, which show a confirmation card. The resolve trigger only comments; it never writes pages on its own.
- **Facts from APIs, prose from the model.** Dates, priority and durations come from Jira; the model writes only the narrative sections.
- **No Forge LLM calls.** All reasoning runs through Rovo.
- **Least privilege.** Read scopes for context; `write:page:confluence` and `write:jira-work` only for the two create actions.

## Use it from any MCP client (Preview)

The same four actions are exposed as MCP tools through a `rovo:mcp` module, so Claude, Cursor or any MCP-compatible client can run the postmortem workflow outside Rovo, with the signed-in user's permissions.

1. A site admin enables the tools: admin.atlassian.com → **Apps → Sites → your site → Connected apps → Postmortem Agent → Tools → Expose tools to MCP-compatible apps**.
2. Add the server to your client, e.g. Claude Code:
   ```bash
   claude mcp add --transport http postmortem https://mcp.atlassian.com/forge/bc7195a4-6de9-411a-a9d5-85c0fc6a6284
   ```
3. Complete the OAuth consent in the browser and pick your site.
4. Ask: "Use the postmortem tools to draft a postmortem for ENGS-32 in the ENGS space."

Tools: `get-incident-context`, `list-confluence-spaces`, `create-postmortem-page`, `create-action-items`. They are also available to custom agents in Rovo Studio (Tools → Add tools → Connected apps).

## Install (judges)

1. Open the installation link from the Devpost submission and install on a site with Jira, Confluence and Rovo.
2. In Rovo chat, pick **Postmortem Agent** and ask: `Draft a blameless postmortem page for <INCIDENT-KEY>`.
3. Optional demo data: run `scripts/seed-demo.js` in the browser console on your site (instructions at the top of the file).

## Develop

```bash
npm install --include=dev
npm run check            # typecheck + tests + forge lint
forge deploy -e development
forge install --upgrade --product jira -e development        # after scope changes
forge install --upgrade --product confluence -e development
forge logs -e development --since 15m
```

Requires Node.js 22 or 24 and Forge CLI 16+.

## Scopes

| Scope | Used for |
|---|---|
| `read:jira-work` | Issue, comments, changelog, links, issue types |
| `write:jira-work` | Follow-up tickets, links, comments, nudge property |
| `read:confluence-content.summary`, `search:confluence` | Finding related pages |
| `read:space:confluence`, `read:page:confluence` | Choosing a space, title checks, reading the page to update |
| `write:page:confluence` | Creating and updating the postmortem page |

## License

MIT
