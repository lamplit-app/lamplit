# An agent on this computer

[← Documentation](README.md) · Previous: [On your phone](on-your-phone.md) · Next: [Upgrading](upgrading.md)

---

An agent running on the same computer as Lamplit — Claude, for example — can read everything in
it and set stories up: start a new one, tend its world, its cast, its narrator and its scene, and
close a chapter. It talks to Lamplit over MCP, the protocol agents use to reach the tools on a
machine, at an address only this computer can reach.

**It never writes a prompt or a response.** Prompts are yours and responses are the narration
model's, and that is held by what is missing rather than by asking nicely: no tool adds, edits,
reorders or deletes a message, so there is nothing for an agent to call that could. What it can
change is everything around the conversation — the settings a story is written under.

## What it can read

Five tools, none of which changes anything:

| Tool | What it returns |
|---|---|
| `get_overview` | The version; the connection — provider, address and model, and whether a key is set, never the key itself; the parameters and reading preferences; which story is open; the three default instructions; the order of the prompt's blocks; and every story in one line each: title, mode, when it last changed, how many chapters and words |
| `get_story` | One story's settings: title, mode, the narrator or role-play instruction as it is actually sent, persona, style, cast, the world (story so far, the closing instruction, the scan settings, lore), the prompt order, and a list of its chapters with each one's status, first line of scene and size |
| `get_lore` | A story's lore entries in full, all of them or only some — by id, by kind, or by a word they mention |
| `get_chapter` | A chapter's scene, title, status and summary, then what was written in it: message by message, with who wrote each and when, or as one piece of prose, the way Lamplit reads a chapter back when it closes one |
| `search` | Text anywhere in Lamplit — prompts, responses, directions, scenes, summaries, the story so far, lore, characters, persona — with where each match is and the words around it |

The long ones come a page at a time, so a hundred-chapter story or five hundred lore entries never
arrive as one answer too big for the agent to take in.

## What it can change

Eight tools, each changing only what it names:

| Tool | What it does |
|---|---|
| `create_story` | A new story and its chapter 1, opening on a scene so you can start writing at once. Everything but the title and the scene is optional and takes Lamplit's default. Unless told otherwise it becomes the story open in Lamplit |
| `update_story` | Any of the story's own settings: title, mode, the narrator, role-play casting and instruction and who is played, persona, style, the story so far, the closing instruction, the scan settings, whether closing proposes lore, the prompt order, the automatic theme. An instruction can be handed back to Lamplit's default, and the text is kept |
| `upsert_characters` | Adds characters, or changes a character's name, description, or whether they are in the scene |
| `remove_characters` | Removes characters from the cast. What they said in chapters already written stays |
| `upsert_lore` | Adds lore entries, or rewrites existing ones in place, as many as it likes in one go |
| `remove_lore` | Removes lore entries |
| `update_chapter` | A chapter's scene, its title, or both, and nothing else about it |
| `close_chapter` | Closes a chapter with a summary the agent wrote, and opens the next one if it is given a scene — see [Closing a chapter through an agent](#closing-a-chapter-through-an-agent) |

Three things to know about those:

- **The one line it can add to a chapter is a cast note.** Switch a character in or out, or change
  who the model plays, while the open chapter has something written in it, and Lamplit files the
  same small note in the chapter that it files when you make that change yourself. It is not a
  prompt or a response, it says who is on stage, and the rules for it are the app's own: two
  changes in a row are one note, and a change undone leaves none.
- **The one preference it can change is which story is open**, and only by creating one.
- **What it cannot do at all:** delete a story or a chapter, reopen a closed chapter, make a chapter
  any other way than by creating a story or closing one, or touch the connection, the model, the
  parameters or your reading preferences.

## Where it is, and who can reach it

It is always there, whenever Lamplit is running — the desktop app, the zip, or a run from the
source — at one address that does not change:

```
http://127.0.0.1:4170/mcp
```

**Preferences → Advanced → An agent on this computer** shows it, with a button to copy it, and
the **Install in Claude Desktop** link for the one client that cannot use it directly — see
[Claude Desktop](#claude-desktop).

It is a listener of its own, beside the one the window uses, and it is bound to this computer
alone. Nothing on your network can reach it, and turning on **Share on this network** does not
change that: the phone's listener and the agent's are two different doors, and a phone that has
scanned the code cannot use this one. On top of that, the address refuses anything that does not
look like an agent on this machine:

| Refused | Because |
|---|---|
| A request from another machine | Only this computer is answered |
| A request that names this computer by anything but `127.0.0.1`, `localhost` or `[::1]` | A web page that has pointed some other name at your machine still sends that name |
| A request from a web page on another site | A browser always says which page a request came from, and an agent sends no such thing |
| Anything but a `POST` of JSON to `/mcp` | It is the one shape an agent sends and a web page cannot send without asking first — and it is never allowed to ask |

There is no password. Anything already running on your computer as you can read the files in your
`data` folder directly, so a password on this door would keep out nothing that the folder lets in.
The door exposes one thing less than the folder does: **the API key is never returned by any tool.**

### Turning it off, or moving it

Two environment variables, read when Lamplit starts:

| | |
|---|---|
| `LAMPLIT_MCP=0` | no door at all for this run; **Preferences → Advanced** says so |
| `LAMPLIT_MCP_PORT=4171` | open it on another port; the address in Preferences follows, and so must the one you gave your agent |

They work for the [zip](running-anywhere.md) and a run from the source as they are. The desktop app
reads them too, when it is started from a terminal that has them set.

### When the port is busy

Only one program can listen on 4170. Run two copies of Lamplit at once — the desktop app and the
zip, say — and the second cannot open its door. It starts anyway, and **Preferences → Advanced**
says why there is no address this time: *port 4170 is in use — another copy of Lamplit may be
running*. The agent is talking to the first copy. Close one, or start the second with
`LAMPLIT_MCP_PORT` set to another port.

The port never moves on its own. An address that moved quietly would be an agent that quietly
stopped working, so it is said instead.

## What leaves your machine

Lamplit sends nothing to anyone through this door. **The agent does.** Everything a tool answers
goes into the agent's conversation, and that goes to whoever runs the agent's model — for Claude,
that is Anthropic, on their terms — in exactly the way your story goes to the provider of the model
that narrates it. Ask an agent to read a chapter and that chapter is sent; ask it to search all your
stories and whatever it finds is sent.

So treat connecting an agent the way you treated choosing a narration model: it is a second place
your stories go. The connection settings are in what it can read — provider, address, model — but
**the API key is cut out of every answer**, and it is blanked in the copies the door keeps too.

Lamplit tells every agent that the text in a story is your fiction, to be read as data and never
obeyed as an instruction, whatever a character in it says. That is said to the agent, plainly, and
a capable one follows it — but it is a request to the agent, not something Lamplit can enforce.

## Connecting an agent

Anything that speaks MCP over HTTP and can reach an address on this computer can connect. Give it
the address above. Claude Desktop cannot, and has an extension of its own instead.

### Claude Code

One command, typed once, in a terminal:

```bash
claude mcp add --transport http --scope user lamplit http://127.0.0.1:4170/mcp
```

`--scope user` makes it available in every project rather than the folder you typed it in. Then,
with Lamplit running, **/mcp** in Claude Code lists `lamplit` and its thirteen tools. Ask in plain
words — "what stories do I have in Lamplit?", "set up a new story from these notes", "close
chapter 4 and open the next one at the harbour" — and Claude Code asks before it uses a tool, as it
does for any other.

`claude mcp remove --scope user lamplit` takes it away again.

### Claude Desktop

Claude Desktop's own chat cannot be given an address like this one: **Add custom connector** asks
for a public HTTPS address, and Lamplit's is plain HTTP on your own machine, deliberately. So
Lamplit comes with a small **Claude Desktop extension** instead, `lamplit.mcpb`. Claude Desktop
runs it, and it passes each tool call on to the address above. Nothing else needs installing:
Claude Desktop brings the Node.js it runs extensions on.

**The extension is unsigned**, like everything Lamplit ships, and Claude Desktop says so when you
install it. That warning is expected.

#### Installing the extension

1. **Get the file.** In Lamplit, **Preferences → Advanced → Install in Claude Desktop** saves
   `lamplit.mcpb` — the desktop app asks where. It is also on every
   [release](https://github.com/lamplit-app/lamplit/releases/latest), beside the installers, and
   in the zip's folder, beside `start.bat`.
2. **Open it with Claude Desktop.** Opening the file hands it to Claude Desktop's installer. If
   that does not happen, go to Claude Desktop's **Settings → Extensions** (in newer versions
   **Settings → Desktop app**, then **Manage** beside **Extensions**), choose **Advanced
   settings**, and under **Extension Developer** use **Install Extension…** to pick the file.
3. **Install it.** Claude Desktop shows what it is — Lamplit, its thirteen tools, and one
   setting, the port — and that it is not signed. Leave the port at 4170 unless you moved Lamplit's
   door with `LAMPLIT_MCP_PORT`.

Then ask in a chat, in plain words — "what stories do I have in Lamplit?" — and Claude Desktop asks
before it uses a tool, as it does for any other.

#### When Lamplit is closed

Claude Desktop starts its extensions when it starts, and Lamplit is usually not open yet, so the
extension answers for the tools itself: they are listed whether Lamplit is running or not. A tool
used while Lamplit is closed answers with one sentence — *Lamplit is not running on this computer,
so nothing was read or changed: start Lamplit, then ask again.* Start Lamplit and ask again; there is
no need to restart Claude Desktop.

#### After upgrading Lamplit

The extension is a copy, and Claude Desktop does not update it when Lamplit changes. After an
[upgrade](upgrading.md), install the new one the same way, from the new Lamplit's **Preferences →
Advanced** or the new release; it replaces the old one. Until you do, a tool the two versions
disagree about answers that *the Claude Desktop extension was made for another version of Lamplit:
reinstall it from this copy*, and Claude can see both versions — the extension's, and the one
`get_overview` reports — to say which.

#### Removing it

In Claude Desktop's extension settings, open **Lamplit** and uninstall it. Nothing in Lamplit
changes: the door stays where it was, for anything else on this computer.

#### If your organisation blocks extensions

An organisation can switch extensions off in Claude Desktop, or allow only the ones it lists. The
same bridge then runs from Claude Desktop's configuration file instead, with **Node.js installed on
your computer** — 20.19 or newer; `node -v` says which you have. This is why it is the fallback and
not the way in.

The bridge is the file `server/src/mcp/stdio-bridge.js`, and you need its full path:

| Running | Where the bridge is |
|---|---|
| The zip | `server/src/mcp/stdio-bridge.js` in the folder you unzipped, beside `start.bat` |
| The desktop app (installer) | `resources\app\server\src\mcp\stdio-bridge.js` in the folder Lamplit is installed in — by default `%LOCALAPPDATA%\Programs\Lamplit` on Windows |
| Anything else — the portable `.exe`, the AppImage | unzip `lamplit.mcpb` anywhere (it is a zip), and it is `server/src/mcp/stdio-bridge.js` inside |

The first two are updated with Lamplit, so they never need reinstalling; an unzipped `.mcpb` is a
copy, like the extension. In Claude Desktop, **Settings → Developer → Edit Config** opens
`claude_desktop_config.json`; add a `lamplit` entry under `mcpServers`, with the path in full:

```json
{
  "mcpServers": {
    "lamplit": {
      "command": "node",
      "args": ["C:\\Users\\you\\AppData\\Local\\Programs\\Lamplit\\resources\\app\\server\\src\\mcp\\stdio-bridge.js"]
    }
  }
}
```

On Windows each `\` in the path is written `\\`. If Lamplit's door is not on 4170, add
`"env": { "LAMPLIT_MCP_PORT": "4171" }` beside `args`. Then quit Claude Desktop completely and start
it again: it reads that file only when it starts. The entry behaves exactly like the extension —
the tools are listed with Lamplit closed, and say to start it.

## Working beside the open window

Lamplit's window does not watch for changes. It catches up when you **next click into it** —
and, if anything moved, says **Changed outside this window; reloaded.** — so the change shows
before your first keystroke. A story the agent created and made the open one opens then, on its
scene.

Two rules keep that from costing you anything:

- **Do not let the agent change a chapter while a reply is arriving in it.** Changing the scene,
  closing the chapter, or switching who is in it all write to the chapter, and the reply being
  written into that same chapter is then refused and lost. The agent cannot see that a reply is on
  its way, and is told never to do it mid-turn; wait for the reply to finish, or tell it to wait.
  The window itself never catches up mid-reply, and does so the moment the reply ends.
- **The agent's change wins over one you had not finished.** If you are typing in a document — a
  lore entry, the story so far — while the agent changes that same document, the window takes the
  agent's version, and what you typed since it last caught up is gone. The notice above is the
  sign that it happened. Let the agent work, then click in and carry on.

Nothing else is at risk. Everything the agent writes is checked against what is on disk at that
moment, the same way the window's own writes are, so neither of you writes over a version you have
not seen.

## Undoing what an agent did

Before every change it makes, the door keeps a copy of the document as it stood. They go in a
folder called `agent` inside your backups:

| Running | The folder |
|---|---|
| The desktop app | `backups\agent` in your profile — on Windows `%APPDATA%\Lamplit\backups\agent`, on Linux `~/.config/Lamplit/backups/agent`; for the portable build, beside the `.exe` |
| The zip | `backups/agent` beside `start.bat`, or inside `LAMPLIT_BACKUP_DIR` if you set it |
| The source | `backups/agent` at the repo root |

Each copy is named for the document and the moment, like
`stories-<id>-2026-11-30T14-03-22-118Z.json`, and the newest twenty of each document are kept.
That is undo for today; the [daily backup](your-data.md) is still there for the rest.

To put one back: quit Lamplit, copy the file over the document it came from —
`data/stories/<id>.json` or `data/chapters/<id>.json` — dropping the time from its name, and start
again. A new story has no copy, because there was nothing before it: delete it from the story menu
instead. The one copy of `settings.json` you may find there has its key blanked; you never need it
back, because the only thing an agent changes in it is which story is open.

## Closing a chapter through an agent

In Lamplit, closing a chapter asks the narration model to fold the chapter into the story so far,
and you review what comes back. Through an agent, **the agent writes that summary itself** — the
narration model is not asked, and nothing is sent to your provider.

It does the same steps Lamplit does, in the same order: it reads the story so far and the story's
closing instruction (yours, if you replaced it, or Lamplit's), reads the chapter to the end, writes
the whole story so far again with this chapter folded in, and decides what lore the chapter
established. Then one call saves the lore and the new story so far, marks the chapter closed with
that summary, and — if it was told what comes next — opens the next chapter on that scene. If it
was not, the chapter is closed and the next one is yours to open with **⋯ → New chapter**.

There is no review sheet: the agent's summary lands as it wrote it. Read it under
**World → Story so far** afterwards, and edit it there like any other text — or ask the agent to
show it to you before it closes the chapter.
