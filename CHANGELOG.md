# Changelog

## Unreleased

- `hwai local` opens Headwaters Local, the Headwaters app run on your computer and signed in through hwai. The first time, it downloads Local from its public releases and checks it against their checksum; it looks for a newer version once a day (`--update` looks now). Signed out, Local opens on the log-in page and goes on to your dashboard. `hwai local --kill` closes it.
- `hwai account:login` goes on to Local's dashboard once you are signed in, when Local is open.

## 0.3.46

- `hwai account:login` opens a sign-in page that hwai serves on your own computer, where you can log in or create an account. The page is for one sign-in, closes when it is done or after ten minutes, and never receives your key. Approving on the website is now `hwai account:login --website`.
- `hwai account:register --password -` reads the password from stdin, so other programs on your computer cannot see it.
- `hwai account:token` prints the token of your sign-in, renewed if it is about to run out, for a program on your machine that calls the API as you. It never prints an API key.

## 0.3.45

- Agent sessions holds an account for each agent found on your machine (Claude Code, Codex). `feed:accounts sessions` chooses which are read, and `feed:connect sessions --account claude` starts with one.
- Agent sessions keeps only what you typed. The summary a long session starts over from, interruption markers and messages from other agents were taken as yours. A message you sent with a screenshot was left out, and now counts.

## 0.3.44

- When Headwaters has a problem of its own (HTTP 500), `hwai` says so and to try again. It used to ask you to check the base URL.

## 0.3.43

- Apple Mail lists On My Mac among your accounts only when mail is saved there. Empty, it is left out.

## 0.3.42

- `feed:send` takes `--from`: the address an Apple Mail message goes from, one of your own. Left out, a reply goes from the address of yours the conversation used. The answer and `feed:outbox` say which address it is.
- Connecting Signal to draft or send names everything it needs at once. When the link to your phone cannot be made, Signal is connected to be read only, and the reason is given.
- `account:logout` says when `HEADWATERS_TOKEN` or `HEADWATERS_API_KEY` in your shell keeps you signed in.

## 0.3.41

- `feed:status` and `feed:accounts` mark the main address of a mail account that writes from several, so an app can tell it from a shared one.

## 0.3.40

- Apple Mail: only the addresses you chose to have read count as you. A message from an address you left out, such as a shared team address, is shown under its sender's name in a conversation you are both in, and is never taken as your own writing.

## 0.3.39

- `hwai feed:accounts mail` lists the addresses an Apple Mail account writes from, under the account, and each can be read or left out with `--add` and `--remove`. A conversation sent to or written from an address you leave out is not read or searched, in any of your accounts, unless you wrote in it from another address that is read.
- An account with one address shows it beside its name.
- A choice made before this keeps reading the whole account. An address found after you choose is not read until you add it.
- When Mail does not record who a message was sent to, no address is offered and only whole accounts can be chosen.

## 0.3.38

Choose which calendars are read, and a mail sync that one empty message no longer stops.

- New: `feed:accounts` lists the calendars of Apple Calendar and Google Calendar and which are read; `--add` and `--remove` change it.
- Fixed: one forwarded or empty message of yours could make every Apple Mail, Gmail or Outlook sync answer "stale" when your agent sorts it.
- Fixed: `--exclude <contact>` on a mail feed leaves out the whole conversation. Before, what you wrote to them was still read.
- Fixed: the Sent folder of a shared mailbox is no longer taken for yours, and Drafts, Trash and Junk are known in more languages, among them Japanese, Chinese, Korean, Hebrew and Greek.
- Fixed: `feed:search` for a face that does not have the feed is refused. Before, it searched every account.
- Fixed: `feed:pull --all` answers for every feed, also when one of them is held by another computer, and says who holds it and until when.
- Fixed: `feed:connect` on a connected feed keeps its window.
- Fixed: `feed:release` never sends a draft a second time when a send is cut off.

## 0.3.37

Choose which mail accounts are read, and syncs that lose, repeat or get stuck on nothing.

- New: `feed:accounts mail` lists the accounts Apple Mail has and which are read; `--add` and `--remove` change it, and `feed:connect mail --account <address>` chooses when connecting. An account left out is left out of every sync and of `feed:search`. One added to the Mac after you chose is not read until you add it.
- New: `feed:accounts mail --texts` counts what an account you left out had already brought in, and `--forget <account>` deletes it from the face.
- Fixed: a dropped connection, a timeout or a server that is briefly away no longer ends a sync. Reads are asked again; a write is never sent twice.
- Fixed: Messages and Signal keep a question together with its answer when the two arrive in different syncs, and a long history is read whole.
- Fixed: Mail could take the text of another message for one that is not downloaded. Mail that reaches the Mac late is now read, and Sent, Trash and Junk are known in more languages.
- Fixed: Gmail and Outlook skip nothing when they ask us to slow down, and never send a message twice.
- Fixed: Files loses nothing you change while it is being read, and does not open files that did not change.
- Fixed: settings you change while a sync runs are kept.
- Changed: with `--json`, a command that fails says why in `reason`, so a program can tell a sign-in that ended from a connection that dropped.

## 0.3.36

- Fixed: one dropped connection could end a long command, such as a feed's first sync. A read that drops is now asked again, up to twice. A write is never sent twice.
- Fixed: `feed:search mail` could take minutes on a Mac with a very large mailbox. It now looks for up to 30 seconds, newest first, and says how far back it got (`searched_back_to`). `--from` and `--since` make it quicker, and `--until` looks further back.

## 0.3.35

- Fixed: two syncs of the same feed at once on one computer both went ahead, and the second failed with "no valid messages: ... already uploaded". Now one runs at a time, and the other says so.
- Fixed: a `feed:pull` that stopped after sending its messages can be run again. Messages that are already there are no longer an error.

## 0.3.34

- Fixed: a Google Calendar or Gmail feed could fail now and then with "EAGAIN: resource temporarily unavailable". Commands that read their input from another program (`feed:pull --given` and `--apply`, `feed:mark --evidence`, `state:add --jsonl`, `state:propose --ops`) now wait until all of it is there.

## 0.3.33

- Mail feeds: a conversation nobody else wrote in is now stored on the face as a document, not a thread. When somebody answers later, the next part is a thread that opens with a summary of what you wrote.
- Mail feeds: a text you sent again in the same conversation, as it was or revised, is stored once, as its last version.
- Fixed: your own mail was cut at 4,000 characters, sometimes in the middle of a word. It is now read whole, and so is a draft you edit. Other people's mail is still shortened, on a whole word.

## 0.3.32

- A face's picture is now drawn from the face itself, free, and grows busier as the face holds more. `hwai face:avatar:get` saves it as png, svg, or json (the pattern itself) with `--format`; `--version` is 1 to 21.
- `hwai face:avatar:make`, `face:avatar:upload` and `face:avatar:list` are gone: a picture can no longer be made or uploaded. `hwai face:avatar:delete` still deletes a picture uploaded before.
- `state:propose --offer connect_feed|create_face|update_face|create_team` proposes something to do beside the state: a feed to connect, a face to make or update, a team to create. `--name` says it in a line, `--for` names the goal it would help, and `--text` carries what is needed to do it.
- `account:activate --plan direct` gives the $5 payment page that starts pay as you go, with no subscription.
- What an account that has never paid cannot do yet now says how to lift it: `account:topup --amount 5`, or `account:activate` for a plan.
- Fixed: a feed helper that names no kind of writing had its messages refused; they now count as text messages.

## 0.3.31

- `hwai state:leverage` ranks the steps of a state that are blocked on you by what each one sets free: the steps an agent could then do, and the goals it brings closer. `--limit` sets how many to list, `--json` gives every figure.

## 0.3.30

- Gmail and Google Calendar connectors sync like any feed. hwai says which calls it needs (`hwai feed:pull connector:claude_ai_Gmail --plan --given -`), and the app that holds the connector makes them. Nothing handed in is written to disk.
- Connecting the Gmail connector keeps the settings of an earlier `gmail` feed and goes on from where it had read to.
- A calendar informs your goals only. A repeating event counts once.
- Quoted history is now also cut from replies written in a French mail app.

## 0.3.29

- GitHub is a feed for each repository: `hwai feed:connect github:<owner>/<repo>` reads its issues, pull requests and comments with your `gh` sign-in. `hwai feed:repos` lists the ones you can see. It informs your goals and never your face.
- `hwai feed:connect <feed> --goal "<goal>"` says which goal a feed is about; `--goal-state` names a team's.
- Fixed: a mail thread could stop a sync with "the model could not sort this batch".

## 0.3.28

- `--await-from <date>` on `state:add` and `state:edit` says when there is something to do about what a premise waits on. Until then it is waiting, not blocked. `none` clears it, and so does a new `--await`.
- `hwai state:inbox` lists those under "Waiting, nothing to do yet", each with its date, and moves it to "Blocked on you" when the date comes.

## 0.3.27

- `hwai face:test` asks a face you own what its person chose: questions with four options each, one of them the person's. The face picks without being told which.
- `hwai face:fidelity` shows how often it is right, 0 to 100, over its latest 100 tests. A face has no score until it has answered 100, and guessing scores 25.
- `hwai face:trust` sets how far your agents may rely on a face: `none`, `some` or `full`. Every face starts at `none`. `face:get` shows a face's trust and fidelity.
- The older `face:fidelity:*` commands, which scored a face out of 10, are gone.

## 0.3.26

- `hwai state:propose --target <state id>` holds a proposal in your own state for another state you can write, such as a team's. Accepting it (`state:proposals --accept`) writes it there in one step. A key that state already has is refused before anything is written.

## 0.3.25

- `hwai group:admin <team> <username>` makes a member of a team an admin; `--remove` makes an admin an ordinary member again. A team can have several admins, and the last one cannot be removed.
- `group:edit --manager` hands over your own admin role; other admins stay.

## 0.3.24

- `group:invite <team> <email>` invites by email: the address is sent a code, which `hwai group:join <code>` takes, with an account made with any email. An address is emailed at most once per team in 10 days. If the email does not arrive, check spam.
- `group:invite` help says invites go by username or email.

## 0.3.23

Teams: groups of faces whose owners work together.

- `group:create --kind team` makes a team. A group's kind is `collection` (the default) or `team`, set when it is made.
- A face its owner puts on a team is shared with everyone on it. `group:list` marks teams.
- `state:create --team <id>` opens a state the team owns: its members write it, its manager owns it. `state:rename --team <id>` gives one of your states to a team (`--team ""` takes it back).
- `group:edit --manager <username>` hands a team to another member; its states go with it.
- `group:invite <team> <username>` invites someone: the team shows in their `group:list`, and they join by adding a face of their own. `--list` shows open invites, and `--cancel <id>` withdraws one, or declines yours. Invites by email, with a code that `group:join <code>` takes, open soon.

## 0.3.22

Signal can be set to drafts or send, like Gmail and Outlook.

- **Signal drafts and send:** choosing drafts or send links `signal-cli` to your phone once, as one more linked device. A code is shown as a picture on this Mac for you to scan in Signal (Settings > Linked devices); the code never leaves the Mac. Drafts stay in the outbox until you send them; with send, agents send from your account.

## 0.3.21

One trust level per feed, a sync interval of your choosing, and connectors as feeds.

- **Trust level.** `hwai feed:trust <feed> none|some|full` replaces choosing a mode and a goals setting separately. None: agents only read, and every change to your goals waits for you. Some: agents write drafts for you to send, settle the steps your own messages prove done, and propose everything else. Full: agents send for you, change your goals and start ready tasks, asking only when they need more. **Check your feeds' trust:** each one starts at the lower of its two old settings. Trust guides agents; what they can actually do is set by the permissions you grant each sign-in.
- **Sync interval.** `hwai feed:every <feed> 5m|30m|1h|4h|12h|1d` sets how often a feed is read, and `hwai account:preferences feed_sync_seconds` sets the default for new feeds (4 hours unless you change it). A read that finds nothing new no longer adds a line to your state each time: it renews the feed's "up to date" only once that is half used up.
- **`feed:enable` no longer takes `--ttl`.** Set the interval with `hwai feed:every`.
- **Connectors as feeds.** `hwai feed:connect connector:<name>` adds a connector from your agent as a feed. Your agent reads it on schedule and records what it read with `hwai feed:mark`.
- **Task proposals.** `hwai state:propose --task` proposes starting a step that is ready, for you to accept.

## 0.3.20

A sync can now propose a change to your goals instead of making it, and you choose per feed or folder what agents may do.

- **`hwai state:propose`, `hwai state:proposals`:** propose a change to a state without writing it, list the open proposals (each with its kind and whether it still applies), and accept or dismiss one. `state:add`, `state:edit` and `state:delete` take `--propose "<why>"` to propose instead of write.
- **`hwai feed:goals`:** what agents may do to your goals with what a feed or folder shows. Ask proposes every change; settle closes only a step your own act shows is done and proposes the rest; edit writes. Feeds start on settle, folders on ask. `feed:status` shows each feed's and folder's setting.
- **`hwai state:inbox`** counts the open proposals in each state and lists them.
- **`--author`** on `state:add` and `state:edit` signs a write with where it came from, so you can see which feed or folder each proposal came from.

## 0.3.19

Files: a face can read folders on this computer and keep up with what changes in them.

- **`files` feed.** `hwai feed:connect files --path <folder> --face <alias>` reads text, Markdown, Word, RTF, HTML and PDF files under the folders you give. Each file is fingerprinted, so a file that has not changed is not read again, and a changed one sends only its new paragraphs.
- **`hwai feed:paths files --add <folder> --remove <folder>`** changes the folders a face reads.
- **Premises can point at a source.** `hwai state:add` and `state:edit` take `--ref <file, folder or URI>` (repeatable; `--ref none` clears). When a file a premise points at changes, the next pull opens that premise again to be checked.
- What a pull finds in a file carries the file's address and version, so the goals it writes can point back at it.

## 0.3.18

Three new feeds, and a way to add your own.

- **Calendar**: the events in Calendar on your Mac, a year back and a year ahead, then what was added or changed. Birthdays, subscribed calendars, hidden events and reminders are left out. Needs Full Disk Access.
- **WhatsApp**: WhatsApp for Mac, read on every pull, with people named from your Contacts. Without the app, chats exported from your phone, saved in `~/.headwaters/feeds/whatsapp`.
- **Telegram**: chats exported from Telegram Desktop as JSON, saved in `~/.headwaters/feeds/telegram`.
- **Feed helpers**: any program named `hwai-feed-<id>` in `~/.headwaters/feeds` or on your PATH is a feed, and `feed:list`, `feed:connect`, `feed:pull`, `feed:search` and `feed:send` use it. The README has the protocol and a complete example.

## 0.3.17

A new feed: Signal.

- **Signal**: connect it with `hwai feed:connect signal` to read Signal for Mac on this Mac, like Messages: your one-to-one and group conversations, with people named by your Contacts or their Signal profile.
  Connecting asks macOS once to let hwai open Signal's key in your Keychain; later syncs ask nothing. `hwai feed:disconnect signal` forgets it.
  Install Signal for Mac and link it to your phone with your message history first, and install sqlcipher (`brew install sqlcipher`).
  `hwai feed:search signal` works too. Signal is read only for now.

## 0.3.16

A new feed: Outlook.

- **Outlook**: connect it with `hwai feed:connect outlook` to read your Outlook.com, Hotmail or Microsoft 365 mail, like Gmail: the conversations you have written in. You sign in to Microsoft in your browser.
  It reads only, unless you choose drafts or full when connecting.
  `hwai feed:search outlook`, `feed:send`, `feed:outbox` and `feed:release` work with it as with Gmail; drafts are kept in your Outlook drafts.
- **Names from Contacts in your mail**: Mail and Gmail now name a sender by the name your Contacts have for their address.
- **`hwai feed:contacts "<name, number or address>"`**: who someone in your feeds is, from the Contacts on this Mac. Read on your Mac; nothing is sent.

## 0.3.15

Changing what agents may do with Gmail no longer risks your sign-in.

- **`hwai feed:mode gmail`**: when a mode needs a new Google sign-in, the one you have stays, and keeps working, until Google gives the new one. A sign-in left unfinished in the browser, or timed out, changes nothing, and Gmail stays in its old mode.
- **`hwai feed:disconnect gmail`** now tells Google to end the sign-in before removing it from this computer.
- A sign-in Google no longer accepts now says so plainly, and asks you to run `hwai feed:connect gmail` again.

## 0.3.14

- **`hwai face:edit --clear-tags`** removes every tag from a face. `--tag` replaces the tags, but could not leave a face with none.

## 0.3.13

Feeds can write as well as read.

- **`hwai feed:mode <feed> [read|drafts|full]`** sets what agents may do with a feed on this machine. read only reads it, and is the default. drafts writes drafts that you send. full sends for you, and is meant for an account of the agent's own. `hwai feed:connect --mode` sets it when connecting. `hwai feed:list` shows each feed's mode.
- **`hwai feed:send <feed>`** writes a message, to someone (`--to`) or into a conversation (`--thread`). In drafts mode it becomes a draft and you get a pointer to it. A Gmail draft goes to your Gmail drafts. A Mail or Messages draft is kept on this machine, in `~/.headwaters/outbox`. The text is never sent to Headwaters.
- **`hwai feed:outbox`** lists the drafts kept on this machine, or shows one. **`hwai feed:release`** sends one.
- Gmail asks for permission to write drafts only when its mode is drafts or full.

## 0.3.12

- **`hwai state:inbox`**: what is waiting on you, across the states of all your faces, in one call. It lists every premise blocked on you and every proposed goal, each with its face, goal and state. `--json` returns the full answer.

## 0.3.11

Search your feeds.

- **`hwai feed:search <feed> "<words>"`** finds messages in a connected feed: `imessage`, `mail` or `gmail`. It searches everything the feed holds on this computer, not only what a pull sent to your face. Every word must match; hits come newest first, each with its conversation, who sent it, when, and the text. `--limit`, `--since`, `--until` and `--from` narrow it. Nothing is sent to Headwaters.

## 0.3.10

Two new feeds: Apple Mail, and Gmail in early access.

- **`hwai feed:connect mail`** reads the mail the Mail app keeps on this Mac. It only reads, and nothing is copied. It takes the conversations you wrote in, keeps each message's own words (quoted replies, forwarded blocks and phone signatures are cut), and skips junk, trash, drafts and bulk mail such as newsletters. Like the other Mac feeds, it needs Full Disk Access for your terminal.
- **`hwai feed:connect gmail`** (early access) opens your browser to sign in to Google with read-only access to your mail. For now only accounts Headwaters has added as testers can sign in, and Google asks them to sign in again every 7 days: run `hwai feed:connect gmail` again when it says so. `hwai feed:disconnect gmail` forgets the sign-in.
- **`hwai feed:pull`** no longer stops when one feed cannot be read: that feed is reported as failed and the others carry on.

## 0.3.9

Sign in through the browser, with your whole account.

- **`hwai account:login` with no username now signs in through the browser.** It opens headwaters.ai, you approve this computer, and the browser comes back to the CLI on this computer. This sign-in reaches your whole account, as a password sign-in does: billing, cards, API keys and the rest. The page says so before you approve.
- `hwai account:login <username>` with a password works as before.
- `--device` works as before, and still reaches your plan's allowance only, never billing or API keys.
- `hwai account:logout` ends a browser sign-in on the server too.

## 0.3.8

`hwai feed:pull` now uploads only what is new.

- Each sync of a conversation becomes a new segment `<conversation>/0001`, `/0002` and so on. Each segment opens with a short summary of the conversation so far, from a speaker that is not the face. A compile then charges only for the new messages, not the whole conversation again.
- `--unattended` never bills credits for the summary; it uses your linked ChatGPT plan or nothing. `--plan` and `--apply` let your agent write it.
- A thread made by 0.3.7 is picked up as the start of its series.
- Messages are matched by when they were sent, so a sync never uploads the same message again or skips a new one.

## 0.3.7

- **`hwai feed:pull` keeps one thread per conversation.** A resync adds the new messages to the conversation's existing thread instead of uploading another copy. Each Messages conversation month and each agent session is one thread.
- **`hwai feed:disconnect` keeps the record of what was imported.** The cursor and the settings stay, so `hwai feed:connect` resumes where it stopped and nothing is read or sent twice.

## 0.3.6

- **New: `hwai face:upload`.** Puts a source on a face without compiling it: `hwai face:upload FACE --file PATH --kind document --medium M` for a document, or `--kind thread --face-speaker NAME` for a conversation. Nothing is compiled or billed until you run `hwai face:doc:make` or `hwai face:thread:make`. A thread file is a transcript (`Name: words` lines) or a JSON array of `{role, name, content}`.

## 0.3.5

Proposed goals.

- `state:add KEY VALUE --kind goal --status proposed` adds a goal that is only suggested. Nothing works on it, and it is not part of the state's progress, until you accept it.
- `state:edit KEY --status stated` accepts (spawns) it, with no `--said`. It then becomes an ordinary goal and keeps its words and refs.
- `state:delete KEY` dismisses it.

## 0.3.4

`hwai feed:pull` can let your own agent do the sorting, and a scheduled sync never bills credits.

- `feed:pull <feed> --plan` reads the feed and prints the sorting work as JSON: the instructions for each step and each batch's conversations. It sends nothing and moves nothing.
- Your agent answers each step with its own model, on your own plan, and `feed:pull <feed> --apply <file|->` finishes the pull from those answers: it checks them, then writes to your state and face as a normal pull does. Pass `-` to send the answers on standard input, so nothing from your messages is written to a file. A plan the feed has moved past is refused.
- A route answer must name each of the batch's conversations once, by its key. An agent's answer that changes, leaves out or repeats a key is refused before anything is written; the model's own answer is asked again, up to three times. Before, such a conversation was dropped without a word.
- `--unattended` is for a schedule: with ChatGPT linked it sorts on your ChatGPT plan, and never falls back to credits; without it, it calls no model, leaves the feed due and says so.

## 0.3.3

`hwai feed:pull` says what it found as it goes, and reads faster.

- Each step now reports what it found, for example "Read 10 conversations: 8 bear on your plans, 10 show how you write" and "Found 3 plans, 1 thing waiting on you and 2 things you're waiting on".
- One item per matter: a booking, a promise and an open loop about the same thing come back as one item, an open loop says who is waiting on whom, and people are named.
- Batches are read three at a time, so a pull takes about half as long. A failed batch stops the rest, and a rate limit waits before trying again.

## 0.3.2

A face can now be fed from the person's own writing where it already lives, and a premise can say how long a check of it holds.

- **Feeds.** `hwai feed:connect <feed> --face <alias>` connects a feed to a face that has its own state: Messages, Notes, or what the person typed to their coding agents. `hwai feed:list` shows what this machine can read. `hwai feed:pull <feed>` (or `--all`) reads what is new where it is, with nothing copied to disk. A model then sorts each conversation: everyday writing goes to the face as style material, and writing where the person explains, decides or advises is compiled, but only with `--compile`, richest first, within `--max-compile-tokens`. What bears on their goals and promises is written to the state's log as evidence. `--stock` only reads and counts. `hwai feed:status` shows how far each feed has read, and `hwai feed:disconnect` removes one. Each feed's settings and progress are kept on the face's state, so every machine sees the same, and two machines never pull the same feed at once.
- **Pause a feed.** `hwai feed:disable <feed>` stops a feed without disconnecting it: a pull skips it and it never asks for a sync. `hwai feed:enable <feed>` turns it back on, with no new sign-in. `feed:status`, and `feed:list --face <alias>`, show which feeds are disabled.
- **Stage before compiling.** `hwai feed:pull --stage` uploads the conversations worth compiling as the face's documents and threads without compiling them, so each one can be compiled or deleted later. It cannot be combined with `--compile`.
- **Evidence kinds.** A pull's evidence says `promise` for something the person promised.
- **A TTL on a premise.** `hwai state:add` and `hwai state:edit` take `--ttl <seconds>`: how long a verification of the premise holds. Once that long has passed, it reads as expired and counts as not verified until it is verified again, and each verification restarts the clock. `--ttl none` clears it. After a write, the reply says until when the verification holds.

## 0.3.1

A face can now have a state of its own, and a state can be named by its face.

- **A face's state.** `hwai face:edit <face> --state fs_...` points a face at a state you can read; `--state ""` clears it. `hwai face:get` shows it. `hwai state:create --name "Me" --face me` creates a state and points the face at it.
- **Name a state by its face.** Wherever a state goes (`--state-id`, `hwai state:use`), a face written in full, `@you~me`, names that face's state. `hwai state:use @you~me` writes the state's own id to `.headwaters/state`, so pointing the face at another state later does not move the folder.
- **Write the face in full.** `me`, `~me` and `@~me` are refused as a state, with the full form in the message (a shell expands a leading `~`).
- **Expiry.** A state expires 30 days after it was last read or written; a state a face points to does not expire.

## 0.3.0

A causal state can now be shared, watched live, and handed out as tasks, and its premises can name the people and things they are about.

- **Claim is now task.** `state:claim` is gone: `hwai state:task "<key>" <name>` gives a branch to one agent, `--release` gives it back, and `--author` replaces `--agent`. A task can also say what the agent was asked to do (`--prompt`), which virtual models it may call (`--model`, whole or any part of one), which cookbooks it reads (`--cookbook`) and rules for using them (`--rules`). Reads show `tasked_to` and `tasks` where they showed `claimed_by` and `claims`.
- **Sharing.** `state:share --add <username or email>` lets another account read, write, task and fork a state; `--with` sets the whole list instead; `--everyone` shares it with every account; `--none` stops sharing; `--list` shows who has it. Anyone taken off loses access at once, and their tasks are released. `state:publish` lets every account read and fork it, but not write to it.
- **Watch.** `state:watch` prints each write to a state as it happens, until you stop it or lose access.
- **Identities.** `face:identity:add|list|remove` attaches emails, phone numbers, names and handles to your faces, and `face:whois <value>` finds which of your faces one belongs to. A premise names a face as `@owner~alias`, and a state's read lists the faces its premises name.
- **Things.** A premise names a thing it is about as `#handle` (`#deck is approved`). `state:thing:version` records a new version of it by content hash, and every premise checked against an older version is open again until someone checks it again. `state:thing:location:add|remove` says where it lives: a link everyone who can read the state sees, or a path only you see. `state:thing:feed <handle> <path>` links it to a file or folder on your machine, so a change records a version by itself (`--every`, `--settle`; `--off` unlinks it). Only the content hash leaves your machine. `state:thing:list` shows each thing, the premises that name it, its versions and where it lives.

## 0.2.0

### 0.2.0

Refining a goal is now your agent's own job, guided by the skill.

- **Removed: `state:refine`.** Write sub-goals yourself with `state:add --and` (all are needed) or `--or` (one is enough). To find what a split may leave out, ask a face in chat (`maestro:chat`) to name any condition still needed. It always names something, so treat the reply as candidates and add one only when the goal's own wording requires it. Only tests with evidence verify a premise.
- **`state:choices` and `state:decide` are unchanged,** except that `state:decide` now asks which candidate settles the goal on its own and is most likely to work.
- **Older CLIs:** running `state:refine` from an older CLI now stops with "refine was removed: add sub-goals yourself; choices proposes options, decide ranks them (see the skill)", and nothing is charged.

## 0.1.1

### 0.1.1

Premises use one set of names everywhere.

- **Names:** `--kind` (goal, condition, fact or test) replaces `--role`; writes are signed with `--author`; a premise waiting on an authority uses `--await authority`. The old flags still work and are hidden.
- **Context:** `--context` references items by id and `--note` adds free text; both come back as typed context.
- **Display:** premises are named by their key, never by a number. Text says "an authority", "Verified" and "fact".

## 0.1.0

### 0.1.0

A causal state is now one record you can read in parts and hand to a virtual model, and premises say exactly what they need.

- **Premises:** `state:add` and `state:edit` take `--kind goal|condition|fact|test`, `--needs` (an AND/OR expression over other premises), `--reads` (what a test checks), `--context` (references to items in the state's log), and `--said` with an authority's words or a message id. A write shows what the premise was before and which premises it reopened.
- **Reading:** `state:get` takes `--graph`, `--log`, `--keys`, `--query`, `--synopsis`, `--at` and `--input` (the exact text a model would receive).
- **Virtual models:** `maestro:choices`, `maestro:decide`, `maestro:chat`, `state:choices` and `state:decide` take `--causal-state <id>` with at least one part flag (`--graph`, `--log`, `--keys`, `--query`, `--synopsis`); naming no part is refused before any request. The counts the server reports are printed.
- **Refine:** asks with the state itself (`causal_state`) and marks its own yes/no checks so they are never shown to a model.
- **Sign-in:** a refused saved API key no longer falls back to the saved login; the refusal stands with a hint to remove the key. The cached username is used only for the credential actually sent.
- **Fixes:** `face:style:make` and `face:get` no longer point to an option `maestro:chat` does not have.

## 0.0.10

- **One meaning of state:** a state is the text content you ask a virtual model to consider. The help for `--state` and `--state-file`, the errors and the README now say "state" everywhere they said "situation", and the README's States section defines it once. A virtual model never reads a causal state itself: send its text, as `hwai state:get --context` prints it, as the state. Nothing you type changes.

## 0.0.9

- **The state written for a model:** `hwai state:get --context` prints the state as a model reads it: each premise with its role, status, what it says, what it means and what it reads, then its messages. It takes the same selection as the outline (a key, `--up`, `--depth`, `--query`). Send it to a model as the situation.
- **Inputs can be records:** `state:add --on` and `state:edit --on` can name a decision, a choices item or an option (`dec_`, `cho_`, `opt_` ids) as well as premise keys. `state:items` shows the inputs a premise reads apart from the children it rests on, and names each record for what it is (`decision dec_...`, `option opt_...`).
- **The history says who wrote each message:** `state:items` labels each message as the human's, a note, a test run's evidence or a face's reply, with the premises it is about. Before, every message read as "you".

## 0.0.8

- **States keep items:** every `state:` command works on a state's items. `state:get` reads the state as it is now (the whole proof, one branch, or a search), and `state:items` lists its history, every write in order. A key may hold a `/`.
- **Notes are messages:** `state:edit --note` adds a note about the premise as a message item, and `state:items` shows it as a note. `state:add --jsonl` also takes a line with a `type` (message, decision or choices).
- **Refine, choices and decide write what they learn:** `state:refine`, `state:choices` and `state:decide` send the face the state's text and write the results back: the new premises, the options the face proposed (a choices item) and what was decided (a decision item). `state:decide` writes each candidate's p, naming the decision that set it. What you see and type is unchanged.
- **One parent per premise:** a proposal that is already a premise elsewhere in the state is no longer linked under a second parent. It is reported and not written.
- **Old names removed:** `state:claim --session` is gone (use `--agent`), and `HEADWATERS_SESSION` is no longer read; the hooks set `HEADWATERS_AGENT`. `maestro:chat`, `maestro:choices` and `maestro:decide` never take a state.

## 0.0.7

- **Your own face, written with its owner:** every `face:` command, and `group:remove`, takes a face as `@owner~alias`, your own too (`@you~alice`, or `@me~alice`). Before, `face:get` and `face:edit` refused your own face written that way. Messages, hints and `face:list` now show another account's face as `@owner~alias`, never `owner:alias`; `owner:alias` is still read.
- **Faces take text only:** `face:compile` takes text files, PDF and Word `.docx`. An audio or video file is refused before anything is sent, with what to do instead: compile its transcript as a thread. `face:import` is removed.
- **No default model:** `face:create` and `face:edit` no longer have `--default-model`, `face:get` no longer prints one, and `account:preferences` no longer takes `default_model`. Name the model in each request. `catalog:backup` no longer writes it, and `catalog:restore` leaves it out of an older backup and says so in one line.
- **Prices as charged:** `account:llm-costs` and `models:list` show what you are charged, with nothing added on top.
- **Usage by face:** `account:usage` groups by face by default and says so; `--group-by face` asks for it by name.
- **Up to date with the API's names:** tags, group members and `models:list --kind` use the API's current names. `models:list --kind` no longer lists `transcription`.

## 0.0.6

- **Claims belong to an agent:** the session-start hook now sets `HEADWATERS_AGENT`, and every `hwai state:` write sends it as the writer. `hwai state:claim --release --agent <name>` releases every claim that agent holds, whether taken under that name or written with it; `--session` still works as its old name. The session-end hook releases the claims of the agent it names. A shell set up by an older hook keeps working.
- **Faces no longer take tools:** `face:create` and `face:edit` no longer have `--tool`, and `face:get` no longer prints `default_tools`. Faces never used them. `catalog:backup` no longer writes tools, and `catalog:restore` leaves them out of an older backup and says so in one line.
- **Ready for the API's new names:** `state:get "<key>"`, `state:choices`, `state:decide` and `state:refine` use the API's current names for a state and for reading one premise, so they keep working once the old names are gone.
- **Help says what is there:** `state:items` no longer says it shows causes.

## 0.0.5

- **Descriptions with line breaks stay whole:** a FACE.md or TEAM.md description that spans several lines (quoted, or a YAML `|` or `>` block) is now read as one value, the way YAML reads it. Before, each later line with a colon was taken as a key of its own and written back into the file. Values with line breaks are now written on one line with `\n`.

## 0.0.4

- **Sign in without a password:** `hwai account:login --device` shows a short code and a link; approve it on the website and the CLI is signed in. For subscribers: this sign-in spends your plan's allowance only, never credits, and cannot reach billing, API keys or closing the account. It renews itself for 30 days of use.
- **Logout ends the sign-in:** `hwai account:logout` now also ends a `--device` sign-in on the server, not only on this machine.

## 0.0.3

- **Every face has its owner:** examples, help and hints write a face as `@owner~face`, your own too (`@you~alice`). A bare name gets a hint with your username written in, and a saved thread that named a bare face carries on with your username added, once, and says so. `@owner` on its own means every face of that account.
- **Seed faces:** `face:list --seed` lists the seed faces anyone can use, and replaces `--system`. Examples use seed faces such as `@seed~senior-software-engineer`.
- **Named states:** `state:create --name --description` and `state:rename` name a state and say what it is for. `state:list` lists your open states, newest first, and `state:list --search` finds them by words in the name or description.
- **Sign in with one argument:** `hwai account:login <username or email>` replaces `--email`.
- **Sign-up checks match the API:** a username is 3 to 32 characters and can never be changed. A password needs 8 to 64 characters, with an uppercase letter, a lowercase letter, a digit and a special character, and the message names what is missing.
- **A quieter stop hook:** the `state:hud` stop hook prints nothing unless you turn it on with `hwai state:hud --stop on`. The last line still shows in the HUD and the status line.
- **state:refine** says what your plan's allowance covered, where it used to show $0.0000 spent.

## 0.0.2

- **state:edit reshapes the tree:** `--op and|or` switches all of a premise's children between sub-goals that are all needed and alternatives, one of which settles it; `--and "<parent>"` or `--or "<parent>"` moves a premise under another parent as that kind, keeping its own children.
- **maestro:chat reply length:** without `--max-tokens`, the CLI no longer caps a reply at 1,024 tokens on models that need a cap; the server sets it.
- **key:create --face:** the help says a key limited to some faces can use, read and delete only those faces.
- **Clearer messages:** `maestro:decide` yes-or-no answers print the likelier side with its own probability; a key over its budget names `hwai key:edit --budget` instead of a top-up; a composite face is named exactly as written in hints; a compile hint appears only when the refusal is about compiling; `state:refine` ends with what it spent; `face:list` tags another account's faces `[public]` or `[shared with you]`.

## 0.0.1

The first release of `hwai`, the Headwaters command line, published as `@headwaters-ai/cli`.

```bash
npm install -g @headwaters-ai/cli
```

It talks to https://api.headwaters.ai by default. Commands are grouped by topic, as `hwai topic:command`:

- **face:** create a face, compile an author's documents and threads into it, and list, edit, share, publish, compare and delete faces. Also its styles, pictures, tags, fidelity runs and benchmarks.
- **maestro:** ask a face what it would do. `maestro:choices` gives the options it would weigh, strongest first, or the question it would ask; `maestro:decide` gives a typed decision; `maestro:chat` chats with a face on any chat model. `--fast` picks the faster maestro model.
- **state:** a proof in progress that your agent builds with a face, kept on the server: add, edit, refine, claim and close its premises, and get its proof. `state:create --use` makes one for the current directory.
- **state:hud:** the state in three lines, with a toggle (on, off, auto) and hooks for your agent's harness.
- **account:** register, sign in, plan, credits, cards, connections and preferences.
- **key:** create, list, edit and revoke API keys.

Every command takes `--json`, and `--toon` for a more compact form of the same data. Run `hwai <command> --help` for details.
