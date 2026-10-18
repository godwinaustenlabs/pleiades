# Pleiades handbook

One document per app or major feature, each in two parts: **Part 1** is how to
use it from the dashboard, **Part 2** is how it is built (for a developer joining
the project). The Markdown here is the source; the PDFs in `pdf/` are generated.

| # | Document |
|---|---|
| 00 | [The platform](00-platform.md) — start here: architecture, Cloudflare resources, external services, repo, dev and deploy |
| 01 | [Signing in, sessions and JWT](01-sign-in-and-sessions.md) |
| 02 | [Access control, posts and HQ](02-access-control-and-hq.md) |
| 03 | [Email and mailboxes](03-email.md) |
| 04 | [Tasks and repeating tasks](04-tasks.md) |
| 05 | [Your Workspace](05-workspace.md) |
| 06 | [Time logging](06-time-logging.md) |
| 07 | [Human Resources and payroll](07-hr-and-payroll.md) |
| 08 | [Finance and accounts](08-finance.md) |
| 09 | [The accountant agent](09-accountant-agent.md) |
| 10 | [The Slack assistant](10-slack-assistant.md) |
| 11 | [Acquisition and the AI emailer](11-acquisition.md) |
| 12 | [Committee CRM and the client portal](12-crm-and-client-portal.md) |
| 13 | [Operations, Legal and Technology](13-operations-legal-tech.md) |
| 14 | [Files, documents and deleting things](14-files-and-deletion.md) |

## Building the PDFs

```bash
python3 scripts/build-handbook.py              # every document + pdf/Pleiades-Handbook.pdf
python3 scripts/build-handbook.py 03-email     # just one
```

Standard-library Python plus Google Chrome (headless print); nothing to install.
Set `CHROME=/path/to/chrome` if it is not in `/Applications`.

## Keeping it true

These describe the code as of 18 October 2026. When you change behaviour a
document describes, change the document in the same commit and rebuild — a
handbook that is wrong is worse than none, for the same reason an impact report
that under-reports is. `CLAUDE.md` remains the authoritative reference for
developers; Part 2 of each document is the guided tour into it.
