# Privacy Policy – Postmortem Agent

Last updated: 10 December 2026

Postmortem Agent is a Forge app for Atlassian Jira and Confluence, built by Vitaliy Pikalo as an independent developer.

## What the app accesses

When a user asks the Rovo agent (or an MCP client) for help with an incident, the app reads, through Atlassian's APIs and with that user's own permissions:

- the Jira issue, its comments, change history and linked issues;
- Confluence search results and the postmortem page it updates;
- user display names that appear in that content.

## What the app stores

- One Jira issue property (`postmortem-agent-nudge`) on resolved incidents, holding only a timestamp, so the "resolved" comment is posted once.
- The Confluence pages, Jira tickets, links and comments that the user confirms creating. These live in your Atlassian site like any other content.

The app does not store personal data outside your Atlassian site, does not copy content to any external server, and makes no outbound network calls beyond Atlassian's APIs. It runs entirely on Atlassian Forge.

## AI processing

Text generation is done by Atlassian Rovo under Atlassian's terms. The app itself makes no calls to third-party AI services.

## Removal

Uninstalling the app stops all processing. Content it created (pages, tickets, comments) remains in your site and can be deleted like any other content.

## Contact

Questions: open an issue at https://github.com/Vitaliy-Pikalo/postmortem-agent/issues
