# hwai

The Headwaters command line. Compile a **face** from an author's source texts, then ask it, through
**Maestro**, what it would do: it proposes the options it would weigh, strongest first. A face also
steers any chat model's replies, and a decision model's typed decisions. A **causal state** is a proof in
progress that your agent builds with a face, kept on the server.

Commands are grouped by topic, as `hwai topic:command`: `face:*`, `maestro:*` and `state:*`, plus `account:*` and `key:*`.

## Installation

```bash
npm install -g @headwaters-ai/cli
```

Requires Node.js >= 20.

## Quick start

```bash
# Register or log in: you will be asked for your password
hwai account:register --email you@example.com --username you
hwai account:login                # a sign-in page on this computer, in your browser
hwai account:login --website      # or approve it on the website
hwai account:login you            # or your username or email, and type the password
hwai account:login --device       # subscribers: approve a code from another device

# Headwaters Local: the Headwaters app on this computer, signed in through hwai
hwai local                        # install if needed, start, open your dashboard
hwai local --kill                 # close it

# Create a face
hwai face:create --name "Alice" --alias alice \
  --attr gender=woman --attr age=29 --attr occupation="Works as a product designer."

# Compile source texts: her own writing as a document, an interview as a thread
hwai face:compile alice --file essay.txt --medium essay
hwai face:compile alice --file interview.txt --kind thread --face-speaker Alice

# Ask what it would do: the options it would weigh, strongest first
hwai maestro:choices --face @you~alice --state "A startup offers me a lead role at a lower salary." --question "Should I take the offer?"

# Or let it propose the question it would ask
hwai maestro:choices --face @you~alice --state "A startup offers me a lead role at a lower salary."

# Chat: the face steers, gpt-5.4 writes the reply
hwai maestro:chat --face @you~alice --decoder gpt-5.4 -m "Should I take the offer?"

# Decide: typed answers from a decision model, steered by the face
hwai maestro:decide --face @you~alice --state "A colleague asks you to sign a proposal you have not read." \
  --question "Does the speaker sign?"

# Compare and compose
hwai face:diff --face alice --face bob
hwai face:create --name "Alice-Bob" --alias alice-bob --formula "alice | bob"
```

## Commands

```
hwai account:register / login / logout / whoami / refresh
hwai account:connect / disconnect / connections
hwai account:balance / topup / usage / llm-costs
hwai account:plan / subscription / activate / cancel
hwai account:cards / card-add / card-remove / card-default
hwai account:preferences / show

hwai face:create / list / get / edit / delete / stats / attributes / sources
hwai face:diff / neighbors / lock / unlock / publish / unpublish / share / unshare / groups
hwai face:compile                   # compile a document or a thread into a face, and wait for it
hwai face:compile:all / status / stats
hwai face:upload                    # store a document or a thread on a face without compiling it
hwai face:doc:create / list / get / edit / make / pause / reset / delete
hwai face:thread:create / list / get / edit / message / replace / make / pause / reset / delete
hwai face:style:upload / make / status / versions / revert / delete
hwai face:test / fidelity / trust    # ask a face what its person chose, how often it is right, and how far agents may rely on it
hwai face:benchmark:start / get / list
hwai face:avatar:get / delete          # a face's picture, drawn from the face; delete removes an old upload
hwai face:tag:add / list / remove / set / all
hwai face:identity:add / list / remove # the names, emails, phones and handles that mean a face of yours
hwai face:whois                     # which of your faces a name, email, phone or handle means

hwai maestro:choices                # what a face would do: its options, or the question it would ask
hwai maestro:decide                 # what a face would decide: yes/no, a choice, or a score
hwai maestro:chat                   # chat with a face on any chat model; --thread <name> keeps a multi-turn chat

hwai state:create --use / use / get # a state for this directory (.headwaters/state) and its proof
hwai state:add / edit / delete / task
hwai state:share / publish / watch # who else reads and writes it; every account reads it; its writes, live
hwai state:thing:list / version     # the things premises name as #handle; a new version reopens what was read against the old
hwai state:thing:location:add / remove # where a thing lives: shared, or a path only you see
hwai state:choices / decide        # billed: a premise's candidates from a face, and their ranking
hwai state:items / close           # a state's history, every write in order; closing it
hwai state:rename / list           # name and describe a state; list yours, or --search by words
hwai state:hud                     # the state in three lines; on / off / auto; --hook for the harness hooks

hwai models:list                    # the models you can name; --kind takes a list, or all
hwai media:list                     # the media a document can be, with what each covers

hwai group:create / list / get / edit / delete / members / add / remove
hwai group:tag:add / list / remove / set
hwai user:get / follow / unfollow / followers / following

hwai catalog:list / doctor / backup / restore

hwai key:create / list / edit / revoke

hwai config:set / show / clear
```

Run `hwai <command> --help` for details on any command. Every command takes `--json`, and
`--toon` for a more compact encoding of the same data.

## Compiling a face

A **document** is the face's own writing: an essay, a letter, a paper, a book, a poem. Every word
in it is read as the face's. Writing about the face by someone else can also be a document, with
`--perspective third-person`. Text files, PDF and Word `.docx` are read. A face takes text only:
for a recording, compile its transcript.

An interview, transcript, dialogue or any other exchange between speakers is a **thread**. Compile
it with `--kind thread` and `--face-speaker` naming the face, so only the face's turns are used:

```bash
hwai face:compile alice --file interview.txt --kind thread --face-speaker Alice
hwai face:compile @you~alice --file podcast-transcript.txt --kind thread --face-speaker Alice --rush
```

`face:compile` waits for the compile to finish. A compile may have a scheduled start: it says
when, and waits for it; `--rush` starts it as soon as possible, at the rush rate only if it starts before
that scheduled start, and `--no-wait` returns at once. A face runs at most 3 compiles at once, rushed or
not; more wait their turn.

A document's `--medium` is one of the 25 media `hwai media:list` shows, each with what it
covers: a keynote is a `speech`, a diary a `journal entry`. A subcategory is not accepted.

A labelled dialogue compiled as a document is read as entirely the face's own words, other
speakers included. `face:compile` warns when a text file reads as a transcript.

## Maestro

`maestro:choices`, `maestro:decide` and `maestro:chat` are stateless: each call stands alone.
`--face` names the face: your own is `@you~alice`, another account's is `@owner~alice` (a seed face
is `@seed~editor`), and a composite joins faces with `|`, `&`, `-` and `^`. Quote a composite,
because the shell reads `|` and `&`. A composite, `@owner` alone included, has no name or
personal facts: only what shapes the answer is combined.

The face runs on `maestro-1`; `--fast` picks `maestro-1-fast`, which answers sooner and costs 10
times more on the Maestro part. `--decoder` names the model that answers after it: a decision
model for `maestro:decide` (default `jev-latest`), a chat model for `maestro:chat`. The full
model string is accepted in `--face` too:

| `--face` | Command |
|---|---|
| `@you~alice:maestro-1/choices` | `hwai maestro:choices` (Maestro answers) |
| `@you~alice:maestro-1/gpt-5.4` | `hwai maestro:chat` |
| `@you~alice:maestro-1/jev-latest` | `hwai maestro:decide` |
| `@dana~alice:maestro-1/gpt-5.4` | another account's face, published or shared with you |
| `(@you~alice \| @you~bob):maestro-1-fast/gpt-5.4` | a composite |

The decoder's id is written as `hwai models:list` lists it.

### Choices

`hwai maestro:choices` asks a face what it would do (`POST /v1/choices`). Describe the state
with `--state` (prose, at most 3,000 tokens) or `--state-file`, and ask with `--question`:

```bash
hwai maestro:choices --face @you~alice --state "A startup offers me a lead role at a lower salary." --question "Should I take the offer?"
hwai maestro:choices --face @seed~editor --state "A chain bakery opened across the street." --max-choices 3
hwai maestro:choices --face "(@you~alice | @you~bob)" --fast --state-file state.txt -q "What next?"
```

The face proposes the options it would weigh, strongest first. Leave `--question` out and it
proposes the question it would ask. In a state, `hwai state:choices` writes the options into the
state instead. Prices: `hwai models:list --kind upstream`.

### Decide

`hwai maestro:decide` asks what a face would decide: a yes-or-no, a pick between options, or a
place on a graded scale, as numbers.

```bash
hwai maestro:decide --face @you~alice --state "A colleague asks you to sign a proposal you have not read." \
  --question "Does the speaker sign?" --option yes="signs it as asked" --option no="declines to sign"
hwai maestro:decide --face @you~alice --decoder clef --state-file state.txt --questions-file questions.json
```

### Chat

`hwai maestro:chat` sends your message to a face: the face steers, and the decoder writes the
reply. It picks `/v1/chat/completions`, `/v1/responses` or `/v1/messages` from the model catalog;
`--responses` and `--messages` force one. `--thread <name>` keeps a multi-turn conversation
under `~/.headwaters/threads`: the first call starts it with `--face` and `--decoder`, later calls
go on with it (`--threads` lists them, `--show` and `--delete` act on one).

```bash
hwai maestro:chat --face @you~alice --decoder gpt-5.4 -m "What matters most to you in your work?"
hwai maestro:chat --face "(@seed~editor | @seed~senior-software-engineer)" --decoder claude-sonnet-4-6 -m "What makes writing clear?"
hwai maestro:chat --face @you~alice --decoder gpt-5.4 --thread offer -m "Should I take the offer?"
hwai maestro:chat --thread offer -m "And if they raise the salary?"
```

The face's style is chosen for each request, from the face's built styles. `face:style:*` builds them.

## States

A **state** is the text content you ask a virtual model to consider. It can be the same context you give a typical chat or decision model: messages, tool calls, structured prompts, retrieved document chunks, and so on.

It goes in `--state` or `--state-file` on `maestro:choices` and `maestro:decide`: `state` on `/v1/choices` and `/v1/systemone`, and `input` on `/v1/decisions` (OpenAI's field name, the only exception). A model can also read a causal state itself: name it with `--causal-state <id>` on `maestro:choices`, `maestro:decide` and `maestro:chat` (say which parts to send with `--graph`, `--log`, `--query`, `--keys` and `--synopsis`, any mix; the id alone is refused), and the call's output is written into that state's log. The reply says how many premises and log items were read.

A causal state is a proof in progress, kept on the server: a tree of premises joined by AND and OR,
each box proved `[x]`, open `[ ]` or refuted `[-]`, and a last line that names what still stands
between you and a proved goal. Every node is a premise, named by its key. `hwai state:create --use`
makes one for this directory (its id goes in `.headwaters/state`), and every `state:*` command
here or below works on it.

```bash
hwai state:create --use
hwai state:add "the dinner is planned" "A dinner party for six" --kind goal --said "Plan a dinner party for six."
hwai state:add "the guests" "Six, one vegan" --kind fact --said "Six of us, one vegan."
hwai state:add "the menu" "What we serve" --and "the dinner is planned"
hwai state:get
hwai state:get "the dinner is planned" --depth 2
```

`state:add` writes a premise: `--kind goal|condition|fact|test` (a condition by default; a fact is
stated by an authority, given with `--said`, their words or the id of a message of theirs). What it
needs is `--needs '"a" & ("b" | "c")'`, one AND/OR expression over keys; `--and` or `--or` joins
a parent's needs. A test checks what it `--reads`. `--context` says what it was written from, by
reference: ids of log items (a message, a decision, a set of choices), and `--note` the free text it
was written from. `state:edit` changes one: a new value, a test's result
(`--status verified|refuted --context <id of what it showed>`), an authority's verdict on any other
premise (`--status refuted --said "..."`), or what it needs. A write that replaces a value prints it
(`was`) and what the change reopened: run those tests again. `state:get` shows the whole proof, or
with a key one premise, its branch and its messages; `--context` writes the same
selection for a model. `--graph`, `--log`, `--keys`, `--query` and `--synopsis` read the same parts
a model call can read, `--at <id>` as they stood after a log item, and `--input` the exact text a
model would read for them. `state:delete` removes one. Writing and reading a state are free.

Refining a goal is your job: split it with `state:add --and` (sub-goals that must all hold) or
`--or` (candidates, any one enough), check the split with a decide question from a face
(`maestro:decide`), and mark it with `state:edit --complete` when you judge the children are
enough. The skill says how. `state:choices "<key>" --face <alias>` asks the face for candidates, a
cheap, fast brainstorm of competing approaches, and `state:decide` ranks them by which one settles it
on its own and is most likely to work; a ranking never rules a candidate out, only a failed test or
an authority does. These two are billed per call. Each call names the state as its causal state
(the premise and what relates to it; `--graph`, `--log`, `--query`, `--keys` and `--synopsis` show
other parts), and what comes back is written into the state: the candidates, and, by the server,
what the face proposed and what was decided. A yes or no check `state:choices` asks of itself (is a
candidate the same as a premise elsewhere?) stays in the log, marked so a model that reads the log is
not shown it.

Several agents can work one state: `state:task "<key>" <name>` gives a branch to one of them,
with the prompt it was given (`--prompt`), the virtual models or faces it may call (`--model`), the
cookbooks it reads (`--cookbook`) and rules for using them (`--rules`). Writes into the branch by
anyone else are refused until it is released (`--release`) or expires.
`state:task --release --author <name>` releases every task that author holds. Every write takes
`--author <name>`. The older flag names (`--as`, `--agent`, `--role`, `--origin`, `--on`) still work
and are hidden.

`state:add --jsonl <file>` adds many items at once (premises, or a line with a `type`: a message,
a decision or a choices item), and `state:edit --note` adds a note to one, kept in its context.
Name a state with `state:create --name "..." --description "..."` or later with `state:rename`
(`--name` up to 128 characters, `--description` up to 1024; `""` clears one). `state:list` shows
your states, newest first, with their names and descriptions; `--search "dinner friday"` keeps those
with every word in the name or description (up to 10 words), and `--limit`, `--after` and `--all` page.

`state:items` lists a state's history, every write in order, and `state:close` closes it. Like every `state:*`
command, they work on this directory's state unless `--state-id` names another.

### Keep the state in view

`hwai state:hud` prints the state in three short lines, the same size whatever the size of the
proof. It is about one root goal: the one `--goal "<key>"` pins (kept in `.headwaters/hud`;
`--goal ""` unpins it), else the open root goal with children written last. It shows that goal's
status as `state:get` shows it and how many premises in its tree are verified, the next step (the
candidate to try, else the first thing its last line asks, such as refine "the menu" yourself), what waits
on an authority, the environment or a test, and the tasks (`--author <name>` shows yours). It names
premises by key. The last line is the command that shows the detail.

```
HUD · fs_cm7j… · "the dinner is planned" +2 other roots · open · 1/6 verified
next: try "pasta primavera" · waiting: an authority on "the venue is booked"
drill: hwai state:get "pasta primavera"
```

`hwai state:hud --hook <event>` reads a hook event on stdin and prints that hook's output, so the
hook files for Claude Code and Codex are one line each:

| `--hook` | Hook | What it prints |
|---|---|---|
| `session-start` | SessionStart | the whole proof, and sets `HEADWATERS_AGENT`, the name the session's writes carry (Claude Code) |
| `user-prompt` | UserPromptSubmit | the HUD, as added context, on each user message |
| `post-tool` | PostToolUse | the HUD, after an `hwai state:` write or every 15 tool calls |
| `statusline` | Claude Code `statusLine` | the HUD in one line, in the status bar |
| `stop` | Stop, SubagentStop | the proof's last line |
| `session-end` | SessionEnd | nothing; releases every task that agent holds |

`--harness codex` names the agent for Codex. A hook never blocks and never fails: on any
error it prints nothing and exits 0. `hwai state:hud on`, `off` or `auto` sets when the hooks show
the HUD, in `.headwaters/hud` next to the state file. `auto`, the default, shows it when the
directory has a state.

## Feeds

A feed reads one of your own sources where it is and sends a face what you wrote in it. `hwai feed:list` shows what this machine can read, `hwai feed:connect <feed>` connects one to a face, and `hwai feed:pull <feed> --stock` counts what is new without sending anything.

| Feed | What it reads |
|---|---|
| `imessage` | Messages on this Mac, one conversation at a time. |
| `notes` | Apple Notes on this Mac. |
| `mail` | Mail in Apple Mail on this Mac. Needs Full Disk Access for your terminal. It reads the conversations you wrote in, keeps your words and the replies you answered, and leaves out junk, trash, drafts, newsletters and no-reply mail. With several accounts, `hwai feed:accounts mail` shows them and `--add/--remove` chooses which are read. |
| `gmail` | Your Gmail: the threads you have written in, with the same cleaning as Mail. `hwai feed:connect gmail` opens your browser to sign in to Google with read-only access. The sign-in is kept in `~/.headwaters/gmail.json` on this computer and deleted by `hwai feed:disconnect gmail`. If Google ends it, connect again. |
| `outlook` | Your Outlook.com, Hotmail or Microsoft 365 mail: the conversations you have written in. `hwai feed:connect outlook` opens your browser to sign in to Microsoft. |
| `signal` | Signal for Mac, linked to your phone. Connecting asks macOS once for Signal's key in your Keychain. Needs `sqlcipher` (`brew install sqlcipher`). To draft or send, it also needs `signal-cli` and `qrencode` (`brew install signal-cli qrencode`): choosing drafts or send shows a code to scan in Signal on your phone (Settings > Linked devices), which links signal-cli as one more device. If that link cannot be made, it is connected to be read only, and says why. |
| `sessions` | What you typed to Claude Code and Codex on this machine. |
| `files` | Folders and files on this machine that you choose: `hwai feed:connect files --path <folder>`, and `hwai feed:paths files --add/--remove` later. Reads text, Markdown, Word, RTF, HTML and OpenDocument (PDF with `pdftotext`); skips hidden folders and `node_modules`. A file that did not change is not read again; a changed one sends only its new paragraphs, and reopens every premise that refs it. |
| `whatsapp` | WhatsApp for Mac, read on this Mac on every pull (needs Full Disk Access). Without the app, chats exported from your phone (More > Export chat, Without media) saved in `~/.headwaters/feeds/whatsapp`; with one chat, name yourself in `~/.headwaters/feeds/whatsapp.json` as `{"me": "<your name in WhatsApp>"}`. |
| `telegram` | Chats exported from Telegram Desktop as Machine-readable JSON (Settings > Advanced > Export Telegram data), saved in `~/.headwaters/feeds/telegram` or Telegram Desktop's own folder in Downloads. Channels and bots are left out. |
| `calendar` | The events in Calendar on this Mac (needs Full Disk Access): a first pull reads a year back and a year ahead, then what was added or changed. Birthdays, subscribed calendars and hidden events are left out. |

`hwai feed:search <feed> "<words>"` finds messages in `imessage`, `mail`, `gmail`, `outlook`, `signal` or a helper that can search, themselves, not only what a pull sent to a face. Messages and Mail are read on this computer, Gmail is searched through Google with your stored sign-in, and nothing is sent to Headwaters. Every word must appear, in any case; the newest come first, each with its conversation, sender, time and text. `--limit` (default 20), `--since` and `--until` (YYYY-MM-DD) and `--from <name or number>` narrow it (`--from me` for your own).

### What agents may do with a feed

Two settings for each feed, and for each folder of `files`, kept on this machine, not in a state, so nothing written to a state can raise them. They guide agents; what agents can actually do is set by the permissions you grant each sign-in:

- `hwai feed:goals <feed> ask|settle|edit` is what agents may do to your goals with what the feed shows: `ask` proposes every change for you to accept, `settle` settles a step your own act shows (a payment you sent, a reply you wrote) and proposes the rest, `edit` writes what it finds. Files default to `ask`, other feeds to `settle`. `--path <folder>` sets one folder's.
- `hwai feed:mode` is what agents may do in the world with it: `read` only, write `drafts` for you to send, or `full` (send for you). For a folder (`--path`), a draft is a copy beside a file and full means editing the file.

A proposed change waits, read by nothing, until you accept or dismiss it: `hwai state:proposals` lists them, `--accept <id>` writes one and `--dismiss <id>` closes it. `state:add`, `state:edit` and `state:delete` take `--propose "<why>"` to propose instead of write, and `hwai state:propose --ops <file>` proposes several changes as one.

### Feed helpers

WhatsApp, Telegram and Calendar are helpers the CLI carries itself. Any program named `hwai-feed-<id>`, in `~/.headwaters/feeds` or on your PATH, is the feed `<id>`: `hwai feed:list` shows it, and `feed:connect`, `feed:pull`, `feed:search` and `feed:send` use it like any other feed. A built-in feed of the same id wins. The id is lower case letters, digits and hyphens.

hwai runs the helper with one verb as its argument and a JSON request on stdin, and reads one JSON answer from stdout. What the helper writes to stderr reaches you as it is.

| Verb | Request | Answer |
|---|---|---|
| `describe` | `{}` | `{"title", "from", "medium", "can": ["read", "search", "sign-in", "send", "draft"], "problem"?}` |
| `read` | `{"self", "cursor", "since"?, "exclude", "limit"?}` | `{"chunks": [{"key", "title", "medium", "solo", "messages": [{"id", "at", "self", "who", "text"}]}], "next": {"imported_through"?, "position"?}, "counts": {"read", "mine"}}` |
| `search` | `{"query": {"words", "since"?, "until"?, "from"?, "limit"}, "self"}` | `{"hits": [{"conversation": {"id", "label"}, "from", "self", "at", "text"}]}` |
| `sign-in` | `{"write"}` | `{}` |
| `sign-out` | `{}` | `{}` |
| `send` | `{"to"?, "body", "subject"?, "thread"?}` | `{"id"}` |
| `draft`, `read-draft`, `send-draft` | as `send`; `{"id"}` | `{"id"}`; the message; `{"id"}` |

`describe` runs each time hwai lists the feeds, so keep it fast (under 10 seconds) and say in `problem` what is missing (an export, a sign-in). `read` returns messages after `cursor.imported_through`, oldest first, at most `limit`, one chunk per conversation and month, with keys starting `<id>:`; `counts` says how many messages were read and how many are the person's own. A helper that fails exits non-zero with `{"error": "<what went wrong>"}` on stdout. [`examples/feed-helper/hwai-feed-jsonl`](examples/feed-helper/hwai-feed-jsonl) is a complete helper that reads messages from a JSON Lines file.

## Authentication

Login stores a JWT at `~/.headwaters/config.json`. You can also authenticate with environment
variables:

```bash
export HEADWATERS_API_KEY=sk-faces-...
export HEADWATERS_TOKEN=your_jwt
export HEADWATERS_BASE_URL=https://api.headwaters.ai   # optional override
```

## Plans

- **Free**: a $5 activation, added as credits. Everything is paid as it goes, from credits.
- **Connect** ($17/month): 25M choices and steering tokens a month (6.25M a week, 1.6M per 5 hours) and
  500k compile source tokens.
- **Pro** ($49/month): 75M choices and steering tokens a month (18.75M a week, 4.8M per 5 hours) and
  1.5M compile source tokens.

Past an allowance, work is paid from credits only with `api_fallback` on (`hwai account:preferences`).
Choices cost $0.42 per million input tokens and $1.00 per million output tokens on `maestro-1`.
On chat and decisions the steering costs $0.42 per million input tokens plus $0.00042 a call, with no
output charge, and the decoder its listed price plus 5%. `maestro-1-fast` is 10 times the
`maestro-1` price, on the Maestro part only. Compiling costs $16 per million source tokens, $21 for
a rush. Link a ChatGPT account with `hwai account:connect openai` and interviews and style builds run on
the ChatGPT plan. Current prices: `hwai models:list --kind all`.

## License

MIT. Copyright (c) 2026 Headwaters Lab Inc.
