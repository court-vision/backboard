# Backboard

Where a project's work is organized. Backboard stores nested **rows**, each of them one markdown
file, shows them on one screen, and gives Claude a connector to read and write them. It checks nothing
a thread writes and works nothing out from it: a row says what a thread wrote there. The one thing it
does is merge a row's pull requests in order, when its owner says so. The owner answers from the
screen: they tick the steps that are theirs, with a note or without, and that changes the same file.

It was built for Court Vision's way of working (many Claude threads, one person steering) but knows
nothing about Court Vision.

## The model

- A **row** is one piece of work, and it is one markdown file. Rows nest to any depth.
- The file **opens with the row's fields**, one to a line, and under them is its **doc**
  (`src/lib/front-matter.ts`):

  ```markdown
  ---
  title: Fix the export button
  status: On you
  waiting_on: a try on a phone
  thread: https://claude.ai/code/...
  parent: web-app
  ---

  ## Plan
  - [x] Find out why nothing happens
  - [ ] Decide: should an export with no rows say so, or give an empty file?
    - An empty file looks broken in most spreadsheets.
  - [ ] Make the export do what the answer says
  - [ ] Try: the export on your phone
  ```

- **`## Plan`** is a checklist of all that is left to do (`src/lib/plan.ts`). The screen draws it, and
  shows it as done of total. Everything else in a doc is free text: rules, lessons, design notes.
- A step that is **the owner's** starts with a word that says what it asks for: `Press:` (only the
  owner can do it, and work waits for it), `Decide:` (a question that needs an answer) or `Try:`
  (something to look at or try, or an optional chore; no work waits for it). What is "on you" is these
  steps, the open ones, read from the plan. It is written nowhere else.
- **Work that hangs on an answer is a step of its own**, like the third one above, written when the
  question is. When the question is the last open step, its tick closes the row, whatever the note
  under it says.
- **Every change is a new version of the file**, whoever made it: a thread through the connector, or
  the owner on the screen. There is no other way to change a row, so each version is the whole of it,
  and any two can be compared.
- A fenced code block marked `d2` in a doc is drawn as a **diagram** (see "Diagrams" under The
  screen). A doc shows **images** too (see "Images" there). Everything else in a doc is shown as the
  markdown a thread wrote.
- A thread **reads** its row's file and the file of every row above it, so a rule written once on a
  top row reaches every thread under it. It **writes** to its own row and to its parent.
- What is long and read only when it is needed is a **design doc** beside the row's file: a design, a
  spec, a report, the notes of a review. See "Design docs" below.
- The plan's form is kept by the instructions the connector hands Claude (`INSTRUCTIONS` in
  `src/lib/connector.ts`), not by code. Nothing a thread writes is validated, except a row's fields,
  and a merge chain, which has to be one that can run.

Three things are kept beside the file, because they are not what somebody wrote about the row:

- **The merge chain.** Its start is an order that the owner alone can give, and Backboard then merges
  on GitHub by it. In the file it would be a line that any thread can write. The rest of it is a copy of
  what GitHub says, which changes by itself many times an hour.
- **Where a row stands among the ones beside it.** It says something about the list, not about the row.
- **What the list, the search and the counts read** (`rows` in the database): the fields of the newest
  version, its open steps that are the owner's, and how far its plan is. The write that saves a version
  sets them from it (`save` in `src/lib/store.ts`), and nothing else writes them.

## Design docs

A row's file is read whole by every thread under the row, so a 20 KB design does not belong in it. It
gets a file of its own that belongs to the row (`src/lib/design-docs.ts`):

```markdown
---
title: How an export goes out
about: The design of the export, agreed on Dec 30. Built, and still how it works
row: export-button
---

The text, as free as a row's doc.
```

- **`about` is one line on what it is and whether it still holds.** It stands beside the title wherever the
  doc is listed, and a thread decides by it whether to read the rest. A read of a row names the docs of that
  row and of the rows above it, and has the text of none.
- **Its address is `/d/<id>`**, also in the text of a row or of another doc. The id stays when the title or
  the row changes.
- **The text goes past Claude.** A thread would have to write out every word of a file to send it through a
  call. So the `doc` call gives its shell a pass (`src/lib/pass.ts`), which works for 30 minutes and for docs
  only, and the shell sends the file, or fetches one, with `curl`. `read` and `edit` take a doc as well.
- **Nobody buries what another saved.** A file that was fetched says which version it is a change of, and is
  refused when a newer one is there. Every version is kept.
- **Nothing in it is on the owner.** A checklist in it is text. What a thread asks of the owner is a step of
  the row's plan, which can link to the doc.
- A doc can be 400 KB at most, like a row's file, and may have diagrams and images. `archived: true` takes it
  off the lists. A search still finds it, last.

On the screen the docs are under the open row's plan, the last changed first, and **Docs** in the top bar lists
them all by row. They are read there and written by threads.

## The merge chain

A row's work often ends in several pull requests that have to merge in an order, each one waiting
for the one before it to be deployed. A **chain** is that order, written down as a small graph of
steps. Each step is one pull request, with:

- `after`: the steps that must be done before this one is merged. Steps that do not wait for each
  other merge in any order.
- `ready`: the checks that must pass before the merge.
- `reviews`: the reviews the pull request needs before the merge, and who can give each. See "The
  reviews a pull request needs" below.
- `needs`: the checks of this pull request that cannot pass before another step is done, and why. See
  "A check that needs another step" below.
- `done`: the checks that must pass after the merge for the step to count as done.
- `plan`: the plan step the pull request belongs to, in the words of that line of the row's plan.

A step can also be a **wait**, which merges nothing and tells the owner to hold off: see "Waits" below.

What a pull request does is not declared. The screen shows the first paragraph of its description
on GitHub (`src/lib/summary.ts`), read whenever the step is read and again when the description is
edited, so it cannot fall behind the pull request. The connector's instructions tell threads to
open every description with a short blurb in plain prose: what the pull request does and why the
owner should care, with no file paths, names from the code, lists or code.

| Check | On | Passes when |
| --- | --- | --- |
| `ci` | ready | Every check run and commit status on the head commit passed, and no workflow has jobs still to come. A commit nothing has reported on keeps waiting, so leave `ci` out for a repository that runs no checks. |
| `threads` | ready | No review thread is left open, and no review bot is still at work on the pull request. |
| `deployed` | done | For the merge commit, the newest deployment GitHub records in every environment succeeded. |
| `deployed:<environment>` | done | The same, counting only that environment. |

Left out, `ready` is `ci` and `threads`, and `done` is `deployed`. An empty list means no checks: use
an empty `done` where a merge deploys nothing. Two things always hold and are never declared: a
pull request that is a draft or conflicts with its base is not ready, and a step is not done before
its pull request is merged. A new kind of check is one entry in `KINDS` and one verdict function in
`src/lib/checks.ts`.

A thread declares the chain through the connector, and Backboard reads each pull request from
GitHub at once, so the screen says from the start which ones are merged, ready or held up. That
read merges nothing: a chain just declared is not started. The owner starts it from the screen. From then
on Backboard merges a step when the steps before it are done and its ready checks pass, and it
counts the step as done when its done checks pass. A step whose check says no, or whose deploy goes
silent, stops there, and with it every step after it, and what is on the owner says so. A pull request merged by hand is taken as merged. Declaring the chain again
stops it until the owner starts it again, because the owner's press covered the chain as it was. A
step declared again with the same pull request keeps where it stood, except that a done step whose
done checks changed counts only as merged until the new checks are read.

There is no workflow engine behind this, and nothing polls. GitHub tells Backboard when something
happened (a webhook), Backboard reads the facts for the steps that report is about, merges what
became ready, and writes where each step stands in Postgres. A restart loses nothing. The
**Check again** button does the same read by hand.

Two things no report tells of: a deploy that goes silent, and that GitHub can be read again after it could
not be. For both, a step is given a time at which GitHub is asked once more.

**A deploy that goes silent**: its report got lost, or the deploy hangs. So a merged step has a time by
which its deploy should have been heard of, 15 minutes after the last thing GitHub was told of it (or after
the merge, when it was told nothing). Then Backboard asks GitHub once (`watchSteps` in `src/lib/chain.ts`):

- The deploy finished and its report got lost: the step is done and the chain goes on.
- GitHub has something newer, such as a redeploy that began since: the 15 minutes count from that.
- GitHub has nothing new, or cannot be read: the step is stuck. The screen says "Merged, deploy stuck",
  and a chain that was started is on the owner. GitHub is not asked about that deploy again,
  unless it was only away: then as below. If the deploy reports after all, the step moves on by itself and
  the line goes away.

**When GitHub could not be read**, the report that had it read is gone, and the next one may never come. So
the step says since when it may be behind, and when GitHub is asked again (`unread` on the step, `unreadBy`
in `src/lib/chain.ts`):

- Its limit on requests is used up: at the time GitHub gives. Until then nothing is sent, a deploy is not
  called stuck, and a merge it refused for that has not failed. It is made when GitHub takes requests again.
- It did not answer, or failed itself: after a minute, then after twice as long each time, up to an hour.
- It turned the token away, or refused for another reason: not at all, since somebody has to do something first.

Two reads of one step can overlap. One that began before a report was refused does not clear what the report
left, since it may not know what the report was about.

Each of these is one timer. Its time is kept with the step, so a process that starts sets the timers again
(`src/instrumentation.ts`). If the database is away when a timer goes off, the look is tried again after
30 seconds, then after twice as long each time. Set `BACKBOARD_DEPLOY_MINUTES` where a healthy deploy can be silent for
longer than 15 minutes.

**GitHub's limit** is 5,000 requests in an hour for a person, counted over everything that acts as that
person: Backboard's token, and any other token or app of theirs. A step takes ten requests or more to read, and
a busy hour brings a thousand reports. Two things keep Backboard far below it:

- It sends along the mark (ETag) of what GitHub last said at each address, and GitHub does not count the
  answer "not changed". So a read costs what changed since the last one (`src/lib/github-memory.ts`).
- Reports that come in while their step is being read share one more read after it (`src/lib/joined.ts`).

A review bot that is still at work can open a thread any moment, so `threads` waits for it, in yellow,
and is red only for threads that are open. No bot is named in the code or set up anywhere: one counts
by what it shows on GitHub (`reviewingBots` in `src/lib/facts.ts`), so bots can be added and dropped
freely. A bot is at work when it

- was asked for a review and has not given one,
- put 👀 on the pull request, and has not reviewed or reacted since, or
- takes part in the pull request (it commented or reviewed), and a check run of its own has not finished.

A bot that finished with nothing to say, or gave up at a limit of its own, has answered. GitHub reports
no emoji, and a bot often puts its 👀 or its 👍 there a few seconds after its comment. So a bot's
comment is read twice: at once, and once more ten seconds later (`src/lib/later.ts`).

What it cannot see:

- A review bot is unknown until it has shown something, which takes it some seconds after a pull
  request opens. Until then `threads` says "none open".
- A bot that stops for good with its 👀 still up counts as at work for 30 minutes. After that the step
  moves with the next report or read. The second look at a bot's comment is lost if Backboard restarts
  in those ten seconds, and is made up for in the same way.

- A merge that deploys nothing reports nothing, so a step with `deployed` ends up stuck. Declare
  `done: []` for such a repository. Declaring the chain again that way also frees a step that is stuck.
- With `deployed` and two deployers, the step counts as done if the first has succeeded before the
  second has recorded its deployment. Name the environment to be exact.
- Only a deploy has a time. A check or a review that never comes keeps its step waiting before the merge.
- A step that merges in the seconds when a new Backboard process takes over from the old one has no
  timer until the next report or read of its chain.
- It reads at most 1,000 entries of any one list (the checks of a commit, the reviews, comments or
  review threads of a pull request, the deployments of a commit). Past that it counts GitHub as
  unread and leaves the step where it stood, rather than judge it on part of the list.

### The reviews a pull request needs

Who has to review a pull request depends on the change, and only the thread that made it can say. It
says so on the step, in `reviews` (`src/lib/reviews.ts`), and Backboard holds the merge to it:

```json
{ "key": "api", "pr": "acme/api#316",
  "reviews": [
    { "any_of": ["reviewer-a"] },
    { "any_of": ["reviewer-b", "The second reader"], "why": "It is a large change." }] }
```

Every entry is one review that has to be there, and any one of its names can give it. An empty list says
that the pull request needs none. The connector refuses a pull request that says neither, unless it is
merged already, because the owner cannot tell "needs none" from "forgot to say". The screen shows each
entry under "Ready when", with its `why`.

A name is a login on GitHub, or the heading that a reviewer opens its reviews with. The second is for a
reviewer that has no login of its own and posts under somebody else's, the author's too. Such a review is
**signed**: it is submitted as a review, and its text opens with these two lines, the verdict being
`clear` or `fix first`. What comes after them is free.

```markdown
## The second reader

**Verdict:** clear
```

It is then a review by "The second reader", here and in the list of reviewers, and not by the login. It
counts only from a login that can write to the repository, which GitHub is asked, since anybody can review
a pull request of a public one. No reviewer is named in the code or in a setting, so one is added or dropped by
naming it or not. One that gets a login of its own later is named by that.

| On GitHub | Here |
| --- | --- |
| A review that approves, only comments, or is signed `clear` | The review is there. |
| A review that asks for changes, or is signed `fix first` | It holds the step, whatever the other names of the entry said, until the same reviewer approves, says `clear`, or has the review dismissed. A reviewer nobody named holds it too. |
| A bot's 👍 on the pull request, or its own check run for it that ended in success on any of the commits | The review is there: the bot had nothing to say. A check run on a commit that came from another pull request is about that one, and does not count here. |
| A comment, or a check run that was skipped or ended "neutral" | No review. A bot that ran into a limit of its own shows itself like this, and the step says so in the bot's words. |

A review stays good when more commits come after it, and the step says how many did ("2 commits ago").
What it cannot see:

- That a commit after a review changed much. The count is there for the owner and the thread to judge by.
- That a bot only wrote a summary. Its check passes all the same, so do not name a bot on a repository
  where it does no more than that.
- That a signature is true. Whoever can write to the repository can sign with any name.
- A bot's check run that came more than 30 commits before the last one.

**Going ahead past the reviews.** The merge is the owner's to make, so while a review holds one up the screen
has another button, **Skip reviews and merge**. It starts the chain, or carries on one that runs, past the
reviews as the screen shows them: the missing ones, a fix that was asked for, open threads. The step says
that the owner went ahead. Everything else still has to pass, CI for one, and so does what the owner has not
seen: a thread or an ask for a fix that came after GitHub was last read holds the step again. It lasts until
the chain is stopped or declared again.

### A check that needs another step

A pull request can be red for a reason the chain itself takes away: its contract is compared with a
registry, say, that another step has yet to bring it to. Someone who only sees the red has to know that,
and nothing says when it stops being the reason. So a thread declares it on the step whose check it is
(`src/lib/needs.ts`):

```json
{ "key": "service", "pr": "acme/service#5", "after": ["registry"],
  "needs": [{ "check": "contract", "step": "registry", "why": "The registry learns of this service with that merge." }] }
```

What a red `contract` comes to then depends on the other step, and on nothing anyone has to remember:

| The other step | The red check |
| --- | --- |
| is not done | Waits for it, as the step does. It is not shown as failed, and the chain can be started. |
| is done, and the check ran before that | GitHub is asked to run it again, once, and the step waits for the answer. This also happens in a chain nobody has started, since it merges nothing. |
| is done, and the check ran after that | Failed, like any other check. |

A red check that no need names has failed, whatever the needs beside it say. The step has to come after
the one its check needs, and has to have `ci` in its `ready`. Whether a red is from before or after is read
off the time GitHub gives for it, and what was run again is kept with the step (`reruns`), so two reports
that arrive together ask once. What it cannot do:

- Only a job of GitHub Actions can be run again from here, and only once the rest of its workflow has
  finished. For a check of another app the step says so, and someone runs it again where it runs.
- The time a step was deployed is taken as the time Backboard read it, some seconds after GitHub knew. A red run
  from between the two counts as from before, and is run once more than it had to be.
- A run that GitHub was asked for and never makes keeps its step waiting, like any check that never comes.
  **Check again** asks once more after five minutes.
- A job that is run again runs on the commit it ran on before. That helps a check that reads something
  outside its repository. One that needs a newer base branch of its own needs a new commit.

Where a check can be made to pass before the merge, that is better than any need: it then says that the
two fit while they are both still open.

### Waits

A chain can be ready to merge and still have to wait, for a reason no check knows: the merge restarts a
service that has to stay up tonight, or another row's work goes first. A **wait** is a step that says so
(`src/lib/waits.ts`). It has a `why`, and what it is for, which is one of these or more than one together:

| Field | The wait is over when |
| --- | --- |
| `from` | That time has come. |
| `chain` | The merge chain of that other row is done. It stays over if the row is given another chain later. |
| `event` | A thread says that it has happened (`happened: true`, when it declares the chain again). |

The steps after a wait name it in `after`, like any other step. **It holds nothing.** While it stands
the screen says "Wait until ...", with the reason, but the owner can press Merge chain all the same,
and a started chain does not stop at a wait further on. The steps behind it keep their order: a pull
request after a wait still waits for the pull requests before that wait. This is kept by how a chain is
stored. A pull request's `after` in the table names only pull requests, and the waits before it stand
in a column of their own that nothing that merges reads.

Nothing polls for a wait either. A time is compared when the screen is drawn, and an open screen draws
itself once more when the next one comes (`src/components/wake.tsx`). The end of a chain ends the waits
for it, in the write that finished it.

## What Claude gets

The connector is an MCP server at `/api/mcp` with eight calls:

| Call | What it does |
| --- | --- |
| `tree` | Lists the rows, each parent followed by the rows under it. |
| `search` | Finds rows and design docs by the words in them, best first, each with the places that match. See "Search" below. |
| `read` | One row: its file, what the owner last saved in it as a diff, its merge chain, the file of every row above it, and the names of the design docs of all of these. Or one design doc. |
| `write` | Makes a row from its file, or replaces the whole file of one. `if_version` refuses a write over a change the caller has not read. A field that is left out stays as it was. |
| `edit` | Replaces one exact piece of a file, or adds to its end. This is how a status is changed and a step is ticked. It changes a design doc the same way. |
| `doc` | Gives a thread a pass and the two commands its shell needs: one sends a design doc, new or changed, one fetches one. See "Design docs" above. |
| `image` | Gives a thread a pass and the two commands its shell needs: one sends an image for a doc, one fetches an image a doc has. See "Images" below. |
| `chain` | Declares a row's merge chain, the reviews each pull request needs, its waits and what its checks need too, replacing the one it had. An empty list removes it. |

Nothing is deleted. A row leaves the list with `archived: true`, and every version of its file stays.
Claude cannot start a chain or merge anything: only the owner can, from the screen.

Claude Code hands a session only the first 4,096 characters of a connector's instructions (measured
2026-12-22), and `INSTRUCTIONS` is longer than that. The descriptions of the calls arrive whole. So
what every thread has to know goes near the top of the instructions or on the call it is about.

A thread is not told when the owner saves something. It sees it when it reads its row, as a diff, and an
`edit` that was made without that read is answered with it. A session that began before a row was one file
may still call `set`, which is gone, and is told how the same thing is done now.

## Search

One search (`src/lib/search.ts`) serves the owner's search field and the connector's `search` call,
so both find the same rows in the same order.

- **Where it looks:** a row's title and id, what it waits on, its plan and the rest of its doc in the
  newest version, and the pull requests and waits of its merge chain. A design doc is found by itself, by its
  title, its `about` line and its text, and is shown under its row's name.
  Archived ones are found too, last, and marked as archived.
- **What it matches:** words, not meaning. A word is found from the start of a word, with its other
  endings (`merge` finds merged and merging), and part of a name counts (`alert user` finds
  `OPS_ALERT_USER_IDS`). Words in double quotes are found side by side. Common words (the, what,
  did) are left out.
- **The order:** rows with the most of the words in one place first (one paragraph, list item, table
  row or step of the plan, with the row's title and the heading above it counting too), then those
  with them side by side, then those with them in the title. A row that lacks some of the words is
  listed only when it has more of them together than any other, or when no row has them all, and it
  says what it lacks.

**On the screen it runs in the browser**, so that every key is answered at once. An open tab keeps a
copy of everything above (`src/lib/text-copy.ts`), taken from `/api/text`, and looks words up in an
index made from it. When a row or a doc is written, the server says so over the connection that
follows a chain (see "The merge chain"), and the tab asks for the rows that changed. Until the copy is
there, and in a browser that cannot get it, the server searches, about half a second after a pause.
Threads always search on the server (`src/lib/search-text.ts`), in the rows as they are at that moment.

Measured 2026-12-22 in Chromium, on a copy of the project's 46 rows with 620 KB of docs:

| | The rows as they are | Ten times the text |
| --- | --- | --- |
| From the key to the results on the screen, median and slowest | 8 and 25 ms | 11 and 40 ms |
| The copy, as it is sent when a tab opens | 0.28 MB | about 2.8 MB |

The size of the copy is what this way costs, and what to look at first when the text grows many times
over. Measured 2027-01-02, 40 design docs of 780 KB add 0.42 MB to it. Nothing about search is stored: the copy and the index live in memory and are made again.

## The screen

One page, in two panes that each scroll on their own. The rows are on the left, nested, with
status, plan progress, how long ago each changed and how many things are on you. A row whose merge
chain is not finished has a small drawing of it and says where it stands. The rows under a row stand
on a shade of their own with a lighter title, and a line ties them to it (`src/lib/nesting.ts`), so
a line from edge to edge and a bold title start another piece of work. The open row is on the right: a header that
stays put (its title, its status, Undo and Mark done), then what is on you, its merge chain, its plan, its design docs, and
the rest of its doc with a line of links to the doc's sections. A click anywhere on a row opens it.
The switch in the top bar changes the list to what is on you across all rows, and counts it, to
every merge chain as one graph, or to the design docs of every row. An open doc takes the place of its row,
and has a button back to it.

The triangle before a row's title collapses the rows under it (`src/components/nested-row.tsx`), and
expands them again. A collapsed row says how many rows are under it and how many of those are live,
which is neither Done nor Later, and its count of what is on you takes in theirs. It stays collapsed
until you expand it, also when you open a row under it from a search or a link: the collapsed row is
then shaded in that row's place.

The field above the list searches as you type (see "Search" above). What it finds takes the list's
place, with the lines that match, and a click opens the row at the best of them with the words
marked. A moment after you stop typing, the search is part of the page's address (`?q=`), so it is
still there after you open a row, press a button or reload. Empty the field, or press All rows, On you, Chains or Docs, to get the list back.

Beside the field is the order of the rows (`src/lib/sort.ts`): the order threads put them in, last
updated, longest untouched, newest, oldest, by title either way, or most on you. A row always stays
under the row above it, so an order is between rows that sit beside each other. For last updated,
longest untouched and most on you, a row counts with every row under it, so one with live work
under it does not sink. Rows that tie keep the order threads put them in. In newest and oldest the
time shown is when the row was made. What a search finds keeps its own order, the best match first.

The divider between the panes drags (the arrow keys move it too, and a double-click puts it back),
and **Hide list** in the row's header gives the row the whole width. The list's width, whether it
is hidden, its order, the rows you collapsed, and which sections you opened or closed are kept in
cookies of your browser (`src/lib/prefs.ts`), so the server draws every page the way you left it.
They are how one browser shows the screen, not part of the project: nothing about them is stored
with the rows. On a phone the screen shows one pane at a time: the list, or the open row with a way
back to the list.

The look is plain on purpose: one type family, hairlines, and colour only where it says something.
A status is tinted by its word (On you, Done, and the idle ones: Later, Waiting, Not started) and
always shown as the word a thread set. Light or dark follows the device.

A tooltip is a plain `title`. One component on the page shows it in the screen's own box and keeps
the browser's away. It is the tooltip of Court Vision's
[frontend](https://github.com/court-vision/frontend), and no copy of it is kept here:
`scripts/take-tooltip.ts` downloads it at the commit it names, before `bun run dev`, `build`,
`typecheck` and `test`, and only when that commit is not here yet.

A link to a pull request has more to say than a line, so it gets a **card** (`src/components/pull-tip.tsx`):
the pull request's title, the first paragraph of its description, where it stands and what is in its way,
its checks, its reviews with their open threads, its size, when it was opened and merged, and the row whose
merge chain it is in. It is on the bars of a chain's graph, on the steps in **Chains** and in the open row,
and on every link in a doc that leads to a pull request on GitHub, whoever's it is. A new place gets one by
having the pull request's name in `data-pull`. The page asks the server for a card when the pointer rests on
the link (`src/lib/pull-card.ts`). A pull request in a merge chain is answered from what is kept with its
step, which GitHub's reports keep true. Any other is read from GitHub at that moment and kept nowhere, and
that takes about a second. The server's token may see more than who is signed in does, so it reads only a pull
request that a chain has, or that a doc links to or names. Like a tooltip, a card shows for a pointer and not
for a touch.

A pull request that a doc names in plain text, as `api#24` or `acme/api#24`, is a **link** on the screen, with
the card (`src/lib/pull-names.ts`). The doc stays as the thread wrote it. Only a repository that a merge chain
has counts, on whichever row, and the short name only while no two of them share it. `#24` alone stays text,
and so does a name in code.

The list has three sections (`src/lib/sections.ts`), and every top-level row sits in one of them
with the rows under it:

- **Live**, open: everything that is not set aside, whatever its status says.
- **Later**, closed: its status is the word Later, and every row under it is Later or Done.
- **Done**, closed: its status is the word Done, and so is that of every row under it.

A row with live work under it is always under Live, so open work is never out of sight. A closed
section's line counts its rows and says how much inside is on you. A section stays open or closed
as you last left it, and opens by itself when the open row is in it. The two words are the only
thing that decides where a row sits, and the connector's instructions tell threads to use them
exactly.

### What is on you

One list of everything on you, across all rows (`src/lib/on-you.ts`), in parts:

- **Press now**: the merge chains that are ready to start, and the open steps that start with `Press:`.
  A chain that was started and stopped has its line here too.
- **Decide**: the open steps that start with `Decide:`.
- **Try when you like**: the open steps that start with `Try:`.

Each step is drawn as its row's plan has it, with what is written under it, so there is one text to
read and to keep true. No thread writes a step for a merge chain. Whether it is ready follows from its
steps, so a chain is in the list from the moment it could go through, and out of it once you start it.
The chains that are not started and could not go through now, or have a wait on them, stand under Press
now as **Not yet**, with what holds them up. They are not counted. A row that is set aside for Later
does not put its chain here.

Each part lists the rows that ask, in the order the list is in. A click on a row opens it. The box
before a step and the pencil after it are the same as in the open row: see "What you can change from
the screen". A part stays open or closed as you last left it.

### Every merge chain as one graph

**Chains** in the top bar draws the merge chains of all rows together (`src/lib/chain-map.ts`): a box
for each chain, with where it stands and its steps, and a line to it from each chain it waits for.
The lines are the waits that name another row's chain (see "Waits" above), so a thread declares
nothing more for them, and a chain that should go after another one is on the graph as soon as its
wait is.

- **What is drawn:** every chain that is not done, and whatever one of them waits for: a chain that is
  done, a row that has no chain yet, a row that is archived. A chain that finished in the last day stays
  too, so one you just started does not vanish when it is through.
- **In this order** are the chains with a line to or from another one, each set of them by itself.
  **In any order** are the rest, the ones you can start first.
- **A line** is dashed and yellow while it tells you to hold off, green once the chain it comes from is
  done, and gray when you went ahead without it. A wait for a time or an event is a step inside its box.
  When a chain waits for A and for B, and B waits for A, only the line from B is drawn, unless you went
  ahead with B while the wait for A still stands. A wait that is over has no line once the row it names
  has another chain, since nothing waited for that one.
- **Each chain is started by itself.** One that is yours to start now has its Merge chain button on its
  box, and one that runs has Stop. For any other chain, and to read GitHub again, open its row. There
  is no button for all of them.

The graph has the whole screen until you open a row from it, with a click on a box, or on a step to land
on that step. Then it stands beside the row, as the list does. **Chains** gives it the whole screen
again. With 880 pixels or more it runs from left to right, and scrolls sideways when there are more
chains in a line than fit. In less, beside a row or on a phone, it runs from top to bottom with the lines
beside the boxes. Both are in the page, and the stylesheet picks one, so the server does not have to
know the width.

### Diagrams

A fenced code block marked `d2` is drawn as a diagram, from the [D2](https://d2lang.com) language,
where it stands in the doc. It is drawn on the server by D2's own WebAssembly build (`@d2lang/d2`)
and put on the page as an SVG picture, so nothing a thread writes runs on the page or loads
anything, as with raw HTML in a doc.

- **The look is the screen's** (`LIGHT` and `DARK` in `src/lib/d2.ts`): the Neutral palette, in
  Geist, light or dark with the device. Options passed to D2 win over a diagram's own config, so a
  diagram cannot change its theme. The layout engine is D2's default (dagre) unless the diagram
  names another.
- **Size** (`SHOWN` in `src/lib/diagrams.ts`): at most 80% of the size D2 draws it, since D2's type
  is large beside a doc's. A diagram may be wider than the doc's lines, up to the pane's width. One
  wider than that shrinks to fit, down to 65%, and scrolls sideways past that.
- **A diagram that does not draw** is shown as its source with D2's errors, by line.
- **The connector says how a doc's diagrams came out**: `write` and `edit` answer with whether each
  drew, D2's errors on the doc's own lines, and a note when one is too wide to see without
  scrolling. The doc is saved either way. `read` returns a diagram as its source.
- **Cost:** D2 runs in a process of its own (`scripts/draw-d2.mjs`), started on the first new
  diagram and let go a minute after the last, so its memory (about 230 MB while it runs) goes back
  to the machine and the server stays at its usual size. A drawing is kept by its source, so a doc
  already seen is not drawn again until its diagram changes or the server restarts; a page whose
  diagrams are new waits about half a second for them. A drawing that takes longer than 15 seconds
  is given up, and the process with it.

### Images

A doc shows an image the way markdown does, `![what it shows](/image/<id>)`: a screenshot, a mock, a
chart, a GIF. The images are kept in Backboard's own database, so there is nothing more to set up.

- **How a thread adds one** (`src/lib/pass.ts`, `src/app/image`): an image cannot go through a
  call of the connector, because Claude would have to write out every byte of it. So the `image` call
  answers with a pass and a `curl` command. The thread's shell sends the file with it, and gets back
  the line for the doc. The same pass fetches an image, so a thread can look at one another thread
  put there. A pass works for 30 minutes and for images only. It is signed with a key made from the
  connector's token. The shell has to be able to reach Backboard's address: a Claude Code
  environment that limits its network has to allow the host.
- **Who can see one:** who is signed in, and a thread with a pass. Nobody else, link or no link.
- **What it takes** (`src/lib/images.ts`): PNG, JPEG, GIF and WebP, up to 10 MB, told by their bytes
  and not by their name. SVG is turned away, because one opened by itself can run code. For a drawing,
  there is `d2`.
- **Size** (`.md img` in `src/app/globals.css`): never larger than the image is, up to the pane's
  width, and 640 pixels high at most. A click opens the whole image in a new tab. Images in a
  paragraph of their own stand side by side while each has 240 pixels, and wrap past that.
- **One that is not there** shows its words and says so, and `write` and `edit` tell the thread which
  line it is on. An image at an outside address (`https://...`) is loaded from there by the browser.
- **Cost:** an image is stored once, however often it is sent or shown, and a browser asks for it
  once. The server passes it on in pieces of 256 KB, so a page of large ones does not fill its
  memory. Nothing deletes an image, as with the versions of a doc.

### What you can change from the screen

Everything you change is a new version of the row's file, by you, with the time. So a thread that reads
its row sees what you did, and every version can be opened at the foot of the row.

**Tick a step, or write a note, and Save.** The box before each of your steps ticks it, and the pencil
opens a field for a note. Ticking a `Decide:` opens it too, for the answer. You can do this for as many
steps as you like, on several rows, in the list or in the open row (the same step is one thing in both).
Nothing is saved before you press **Save** in the bar at the foot of the screen, or Ctrl or Cmd and Enter in a
note. Each row then gets one new version. What you have not saved stays in the tab, also when you reload it.

- The tick is `[x]` in the plan. The note is a line under the step, signed: `- **maya, 2026-12-30:** An
  empty file.` Nothing else in the file changes (`changeSteps` in `src/lib/plan.ts`).
- **The last open step makes the row Done**, if its merge chain is done and so is every row under it.
- When steps of the thread's are left and the status was `On you`, it becomes `Answered`: it is the
  thread's turn. Any other status stays as the thread set it. A tick you take back makes it `On you` again.
- If a thread changed or removed a step while you had it open, or changed what is written under it, your
  tick is not put on words you did not read. The other steps are saved, and the bar says which one was not,
  with your note.

**Mark done** ticks every step that is yours and sets the status to Done, whatever else is open. A thread
that changes it after that is told that it was you, and to set it back unless you asked for more.

**Undo** takes back what you saved last on the row, with a new version that has the text from before it. It is
there until a thread writes the row. Like Mark done, it is made on the row as your page showed it: if a
thread changed the row after the page was drawn, nothing is done and the page shows the row as it is now.

A move that needs Claude to act at once (more work on a row, a change of plan, stop working on this) still
belongs in chat, because Backboard cannot tell a thread that you saved something. The rest of the plan,
the doc, the merge chain's steps and where a row sits stay a thread's to write.

### The merge chain on the screen

At the top is the status of the chain as a whole (`src/lib/chain-status.ts`), read off its steps:

| Status | What it means |
| --- | --- |
| Not read yet | GitHub has not been read for every step. |
| Blocked | Someone has to act: a check says no, a merge or a deploy failed, or a deploy went silent. |
| Wait | Not started, and a wait tells you to hold off. Something that is blocked is said first, with the wait beside it. |
| Waiting on checks | Not started, and a check is still running. |
| Waiting for reviews | The same, when reviews are all it waits for. |
| Ready to merge | Not started, and every step would go through as things stand, the later ones too. A red check that needs an earlier step does not count against that. |
| Running | Started, and nothing is in its way. |
| Done | Every step is done. |

Under it the chain is drawn as a directed graph (`src/lib/graph.ts`), from left to right. A step
stands one column after the last step it waits for, and steps that can merge side by side stand
under each other. A chain in a line is one row of bars, which is a progress bar. A bar fills half
way when its pull request is merged and all the way when the step is done, and a click on it goes to
the step. When the chain is held up, or is running, a line under the graph says by what. A wait has no
bar, since nothing of it gets done. It is a stretch of the line: dashed and yellow while it tells you to
hold off, with until when under it, and plain once it is over or you went ahead.

Each step below has its pull request, where it stands, its title, what it does (the opening
paragraph of its description), and what GitHub says of it (`src/lib/facts.ts`):

- **Size:** lines added and removed, and files. The chain's total is above the steps.
- **CI:** each check on its last commit, linked to its page. One that waits for another step of the chain
  has a clock in place of a cross, and "Needs" under it says which step, and why.
- **Reviews:** who reviewed it, the last side each took (approved, asked for changes), and how many
  of the review threads they opened are open and resolved. A signed review is listed by its heading, and
  a bot that read it has "nothing to say". A bot still at work says "reviewing now", in yellow. Then who was asked and has not answered, and who only commented.
- **Opened and merged:** when, by whom, from which branch, in how many commits.

These are read every time GitHub is read for the step, and kept with it. By themselves they only
inform: whether a step may merge is up to its checks, which are listed under them as "Ready when"
and "Done when". A part GitHub could not give holds nothing up unless a check needs it. A step that
is done folds to one line, which opens. When every step belongs to the same plan step, that is said
once above the steps. When every step is in one owner's repositories, a pull request is named without
the owner (`backend#242`).

An open screen follows a chain by itself. The write that moves a chain tells the screens that are
open (`src/lib/live.ts`), over a connection each of them holds (`/api/live`, server-sent events), and
each draws itself again. Nothing polls. A deploy ends the connections, and the screens connect to the
process that took over and draw once. It works because Backboard is one process: run it as two, and
a screen hears only of what its own process did.

It has four buttons:

- **Merge chain** starts it.
- **Stop** holds it. What is merged stays merged.
- **Skip reviews and merge** starts it, or carries it on, past the reviews as they stand. It is there
  only while one holds it up.
- **Check again** reads GitHub again for every step. On a finished chain it shows as **Read
  details**, and only when a step finished before Backboard kept these details.

A press reads GitHub, and may merge, before the server answers, which takes seconds. So the button
says at once that it is at work ("Starting…"), the press is sent from the page, and the chain is
drawn again in place (`src/components/chain-buttons.tsx`). After a start the buttons keep their places for a
second, so that the second tap of a double tap does not land on Stop.

Beyond these and what is above, the screen is read-only: threads write through the connector.

## Setting it up

1. **Postgres.** Any Postgres works (Neon, for one). Set `DATABASE_URL`. The tables are created on
   first use (`src/lib/migrations.ts`).
2. **The connector token.** Set `BACKBOARD_CONNECTOR_TOKEN` to a long random string
   (`openssl rand -base64 32`). With no token set, the connector answers 503 and lets nobody in.
3. **Sign-in.** Create a GitHub OAuth app whose callback URL is
   `https://<your host>/api/auth/github/callback`. Set `GITHUB_CLIENT_ID` and
   `GITHUB_CLIENT_SECRET` to the two values on that app's page, `SESSION_SECRET` to a random string
   (`openssl rand -base64 48`), and `ALLOWED_GITHUB_LOGINS` to the logins that may see the screen
   (comma separated). Sign-in asks GitHub for no permissions and keeps no token from it.
4. **Deploy** the app. It is a plain Next.js app (`bun run build`, `bun run start`). Set the host's
   health check to `/api/health`. It needs no sign-in and answers 200 once the app has reached its
   database and applied its migrations, and 503 until then, so a new deployment takes over only
   once it can serve and the one before it keeps serving until it does.
5. **Add the connector in Claude** as a custom connector with the URL `https://<your host>/api/mcp`
   and the request header `Authorization: Bearer <your token>`. The token is only ever read from a
   header, never from the URL.

The merge chain needs two more things. Without them a chain is stored and shown, and cannot run.

6. **A GitHub token**, in `BACKBOARD_GITHUB_TOKEN`. Backboard reads pull requests, checks, reviews
   and deployments with it, merges with it and has checks run again with it, so a merge is made as
   the token's owner, under the same branch rules. Use a personal access token (classic) with the `repo` scope, and the
   `workflow` scope if a pull request may change a workflow file. A fine-grained token does not
   work: GitHub does not let one read check runs.
7. **A webhook**, so GitHub reports to Backboard. On the organization (or on each repository), add a
   webhook with:
   - Payload URL `https://<your host>/api/github/webhook`
   - Content type `application/json`
   - Secret: a random string of 16 characters or more (`openssl rand -hex 32`), and the same string
     in `GITHUB_WEBHOOK_SECRET`
   - These events: Check runs, Check suites, Deployment statuses, Issue comments, Pull requests,
     Pull request reviews, Pull request review threads, Statuses

   A report whose signature does not match the secret is turned away. Without a webhook the chain
   still works, and moves only when someone presses **Check again** or a step's time to be looked at has come.

`.env.example` lists every variable.

## Working on it

```bash
bun install
cp .env.example .env.local   # fill in DATABASE_URL; set BACKBOARD_DEV_LOGIN to skip GitHub locally
bun run dev

bun run lint
bun run typecheck
bun run test                 # runs on an in-memory Postgres, no database needed
bun run build
```

| Path | What is there |
| --- | --- |
| `src/lib/migrations.ts`, `db.ts` | The tables and the database connection. |
| `src/lib/store.ts` | Every read and write of rows. The connector and the screen both go through it, and every write goes through its `save`. |
| `src/lib/front-matter.ts` | The fields a file opens with, a row's or a design doc's: their schema, reading them and writing them. |
| `src/lib/plan.ts` | The steps of a plan, which are the owner's, and ticking one or putting a note under it. |
| `src/lib/doc.ts` | The parts of a doc: its Plan section, the headings of the rest, and the pieces search looks through. |
| `src/lib/diff.ts` | The lines that differ between two versions. |
| `src/lib/rows-to-files.ts` | The migration that moved each row's fields, and what was on the owner, into its file. |
| `src/lib/search.ts` | Search: taking the words apart, the index, finding and ordering rows, and cutting the passages to show. It runs in the browser and on the server. |
| `src/lib/search-text.ts`, `src/app/api/text` | The text a search looks in, read from the database, and sending a tab the part it does not have. |
| `src/lib/text-copy.ts` | A tab's copy of that text, and its index. |
| `src/lib/view.ts` | Where a row and a design doc are, and what the page's address says besides: the view of the list, and the search. |
| `src/lib/images.ts`, `src/app/image` | The images docs show: storing one, sending it to a browser or a shell, and which images of a doc are there. |
| `src/lib/design-docs.ts`, `src/app/doc`, `src/app/d` | The design docs of the rows: keeping one, sending it to a shell or taking it from one, and its page. |
| `src/lib/pass.ts` | The pass a thread's shell sends and fetches images or design docs with. |
| `src/lib/reports.ts` | What a thread is told after it saved a doc: how its diagrams and images came out. |
| `src/lib/connector.ts`, `connector-auth.ts` | The eight calls, the instructions Claude gets, and the token check. |
| `src/lib/checks.ts` | The checks a chain step can declare, and what each says from GitHub's facts. |
| `src/lib/chain.ts` | The merge chain: declaring it, starting and stopping it, and moving it when GitHub reports. |
| `src/lib/reviews.ts` | The reviews a step needs: declaring them, reading a signed one, and where each stands. |
| `src/lib/waits.ts` | A chain's waits: declaring one, and whether it still stands. |
| `src/lib/chain-status.ts` | Where a chain stands as a whole, and how each step of it is drawn. |
| `src/lib/graph.ts` | The chain as a directed graph: which column and lane each step is in, from left to right or from top to bottom. |
| `src/lib/chain-map.ts` | Every chain as one graph: which are drawn, the lines between them, and where each goes. |
| `src/lib/facts.ts` | What the screen says of a pull request beside its checks: its size, its CI, its reviewers. |
| `src/lib/github.ts` | The GitHub API calls the chain makes. |
| `src/lib/github-memory.ts` | What the client keeps between requests: what GitHub last said at each address, and until when it takes no more requests. |
| `src/lib/joined.ts` | One more read for all the reports that come in while a step is being read. |
| `src/lib/live.ts`, `src/app/api/live` | Tells the open screens that a chain moved, or that a row or a doc was written. |
| `src/lib/pull-card.ts`, `src/app/api/pull` | What the card over a link to a pull request says. |
| `src/lib/pull-names.ts` | The pull requests a doc names in plain text, which the screen makes links of. |
| `src/lib/summary.ts` | A pull request's summary, taken from the first paragraph of its description. |
| `src/lib/asks.ts` | The word a step of the owner's starts with, and the part of the list it puts the step in. |
| `src/lib/on-you.ts` | The list of what is on you: which steps and which chains go where, and the count. |
| `src/lib/saving.ts`, `src/app/api/save` | What the owner has changed and not saved yet, and his Save. |
| `src/lib/sections.ts` | Which of the list's three sections a row sits in. |
| `src/lib/sort.ts` | The orders the list can be in. |
| `src/lib/nesting.ts` | The rows above and under each row, and the lines that tie the rows under a row to it. |
| `src/lib/prefs.ts` | How the owner left the screen laid out, kept in cookies: the list's width, whether it is hidden, its order, the sections he opened, the rows he collapsed. |
| `src/lib/body.ts` | Reading what a request sends, up to a limit. |
| `src/lib/webhook.ts`, `src/app/api/github/webhook` | GitHub's reports: the signature check, and which steps a report is about. |
| `src/lib/later.ts` | One more look some time after a report: a moment after a bot commented, when a deploy has been silent for too long, and when GitHub can be read again. |
| `src/instrumentation.ts` | What runs when the server starts: it sets the timers for unfinished deploys again. |
| `src/app/api/chain` | The screen's three merge chain buttons. |
| `src/app/api/row` | The owner's moves on a whole row: Mark done, and Undo. |
| `src/lib/health.ts`, `src/app/api/health` | The health check the host calls before it sends a new deployment any traffic. |
| `src/lib/session.ts`, `github-oauth.ts`, `auth.ts` | Sign-in. |
| `src/components/board.tsx`, `chain.tsx` | The screen, drawn on the server. |
| `src/components/design-docs.tsx`, `doc-text.tsx` | The docs of the open row, the list of all of them, and an open one. The text and the versions are drawn the same way for a row and for a doc. |
| `src/components/on-you.tsx`, `his-step.tsx` | The list of what is on you, and one step of it, which the open row draws too. |
| `src/components/saving.tsx` | A step's box and note, the bar with Save, and what is kept in the tab until then. |
| `src/components/chain-graph.tsx`, `pull-facts.tsx` | The drawing of a chain, and what GitHub says of a pull request. |
| `src/components/pull-tip.tsx` | The card over a link to a pull request. |
| `src/components/chain-map.tsx` | The drawing of every chain as one graph. |
| `src/components/until.tsx`, `wake.tsx` | What a wait is still for, in the viewer's own time, and drawing the screen again when that time comes. |
| `src/components/searching.tsx`, `search-box.tsx`, `results.tsx` | Searching in the browser: the search he is typing and the links that keep or end it, the field, what it found, and the marks on its words. |
| `src/components/chain-buttons.tsx` | The merge chain's buttons, which say when they are at work, and what went wrong with a press. |
| `src/components/split.tsx`, `sort-picker.tsx`, `step-link.tsx`, `live.tsx` | What else runs in the browser: the two panes and the divider between them, the order of the list, the links from the graph to a step, and following a chain that moves and a row that is written. |
| `src/components/nested-row.tsx` | A row of the list, with the button that collapses the rows under it. |
| `src/components/local-time.tsx` | Times in the zone of whoever reads them. |
| `scripts/take-tooltip.ts` | Downloads the tooltip into `src/from-frontend`, which git ignores. |
| `src/app/globals.css` | The whole look. |

## Not built yet

- Steps that do something other than merge a pull request.
- A GitHub App in place of a personal token, so that Backboard holds a narrower key.
- Changing more of a row from the screen than its owner's steps and Done: the rest of its plan, its
  doc, its place in the tree, parking or archiving it.
- Telling a thread that the owner saved something. It sees that when it reads its row.
