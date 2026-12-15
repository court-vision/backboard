# Backboard

Where a project's work is organized. Backboard stores nested **rows**, each with an optional **doc**,
shows them on one screen, and gives Claude a connector to read and write them. It checks nothing and
works nothing out: a row says what a thread wrote there.

It was built for Court Vision's way of working (many Claude threads, one person steering) but knows
nothing about Court Vision.

## The model

- A **row** is one piece of work: a title, a status (a word the thread sets), and what is on the
  owner. It may also have a link to its thread, a doc, and rows under it. Rows nest to any depth.
- A **doc** is markdown a thread writes however the work needs. Two sections have a fixed form,
  because the screen draws them:
  - `## Plan` is a checklist (`- [ ]` and `- [x]`). The screen shows done of total as a bar.
  - `## PR chain` is a numbered list of pull requests in merge order.

  Everything else in a doc is free text: rules, lessons, design notes.
- A thread **reads** its row's doc and the doc of every row above it, so a rule written once on a
  top row reaches every thread under it.
- A thread **writes** to its own row and to its parent.
- The fixed sections are kept in shape by the instructions the connector hands Claude
  (`INSTRUCTIONS` in `src/lib/connector.ts`), not by code. Nothing is validated.

## What Claude gets

The connector is an MCP server at `/api/mcp` with five calls:

| Call | What it does |
| --- | --- |
| `tree` | Lists the rows, each parent followed by the rows under it. |
| `read` | One row: its fields, its doc, and the doc of every row above it. |
| `set` | Creates a row, or changes the fields passed: status, what it waits on, what is on the owner, its place. |
| `write` | Replaces a row's doc. Earlier versions are kept. `if_version` refuses a write over a change the caller has not read. |
| `edit` | Replaces one exact piece of a doc, or adds to its end. This is how a step gets ticked. |

Nothing is deleted. A row leaves the list when `archived` is set, and every version of a doc stays.

## The screen

One page. The rows are on the left, nested, with status, plan progress and how many things are on
you. The open row is on the right: its fields, what is on you, its PR chain, its plan, and the rest
of its doc. A link at the top narrows the list to rows with something on you. The screen is
read-only: threads write through the connector.

## Setting it up

1. **Postgres.** Any Postgres works (Neon, for one). Set `DATABASE_URL`. The tables are created on
   first use (`src/lib/migrations.ts`).
2. **The connector token.** Set `BACKBOARD_CONNECTOR_TOKEN` to a long random string
   (`openssl rand -base64 32`). With no token set, the connector answers 503 and lets nobody in.
3. **Sign-in.** Create a GitHub OAuth app whose callback URL is
   `https://<your host>/api/auth/github/callback`. Set `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`,
   `SESSION_SECRET` (`openssl rand -base64 48`) and `ALLOWED_GITHUB_LOGINS` (comma separated). Only
   those logins see the screen. Backboard asks GitHub for no permissions and keeps no GitHub token.
4. **Deploy** the app. It is a plain Next.js app; Vercel needs no extra settings.
5. **Add the connector in Claude** as a custom connector with the URL `https://<your host>/api/mcp`
   and the request header `Authorization: Bearer <your token>`. The token is only ever read from a
   header, never from the URL.

`.env.example` lists every variable.

## Working on it

```bash
bun install
cp .env.example .env.local   # fill in DATABASE_URL; set BACKBOARD_DEV_LOGIN to skip GitHub locally
bun run dev

bun run lint
bun run typecheck
bun test src                 # runs on an in-memory Postgres, no database needed
bun run build
```

| Path | What is there |
| --- | --- |
| `src/lib/migrations.ts`, `db.ts` | The two tables and the database connection. |
| `src/lib/store.ts` | Every read and write of rows and docs. The connector and the screen both go through it. |
| `src/lib/doc.ts` | Finds the Plan and PR chain sections in a doc. |
| `src/lib/connector.ts`, `connector-auth.ts` | The five calls, the instructions Claude gets, and the token check. |
| `src/lib/session.ts`, `github-oauth.ts`, `auth.ts` | Sign-in. |
| `src/components/board.tsx` | The screen. |

## Not built yet

- The merge button: merge a row's PR chain in order, waiting for each deploy.
- Changing anything from the screen.
