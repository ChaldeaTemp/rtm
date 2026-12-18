# Changelog

## 0.3.0 — 2026-12-18

### Task board and conversations

- Classic overview and focus now show the same active sessions. Cancelled and completed
  sessions stay in the full list. The overflow count only includes hidden active sessions.
- Roundtable uses pixel portraits based on the model. All three skins group sessions by
  agent and show the newest sessions first.
- Submitting the delivery report completes the task automatically. A follow-up reopens it.
  Workflow reviews still run as configured.
- The answer field keeps focus while agents send updates. Expanded workflow details
  stay within the window.
- Usage analysis groups lead and delegate sessions by task. Choose a session to update
  its totals and daily heatmap.
- **Show in folder** opens the containing folder even for files without an inline preview.
  If the running hub predates this feature, the reader offers to copy the folder path.

### Settings and updates

- Choose a limit of 1–100 consecutive automatic lead turns under Settings → General.
  The default is 16. A user message resets the counter.
- Desktop updates check GitHub Releases at startup and every 12 hours. Choose stable
  (default), preview or off. RTM verifies the download, prepares it separately and
  switches on the next full launch. A failed startup rolls back to the previous build.
- Fixed Kimi and MiMo model labels and handling of MiMo model identifiers after an
  agent update. Task model permissions stay in effect.

## 0.2.0 — 2026-12-18

### Workbench and workflows

- The light and dark terminal workbench includes a live delegation graph, global search,
  slash commands and a collaboration drawer. The flow graph stays within its panel at high DPI.
- Classic shows active tasks as woven lines. Focus mode keeps ongoing work in view and gathers
  returned results on the right. Direct workbench tasks now appear alongside scheduled tasks.
- Open workflows, usage and files from the Classic toolbar without leaving the conversation.
  The current workflow appears as a card in the lead's conversation. Workflow tabs use step
  titles, with a separate review label and searchable internal names.
- Opening a conversation jumps to its newest message. Scrolling back keeps your place while
  updates arrive. Task progress stays visible above the conversation.
- Read linked project files and artifacts and inspect usage by session with a daily heatmap.
- Updated the app icon, including the Windows shortcut and notification variant.

### Task setup

- Start with a lead and choose which subagents may be used. An optional task model allowlist
  applies to the lead, delegated sessions and workflow steps.
- Restore supported ACP sessions after idle release and restart. Agent support varies.
- Windows limits each MiMo process tree to 3 GiB by default. Set `RTM_MIMO_MEMORY_MB`
  to an integer from 512 to 16384 to change the limit.

### Data

- Chat messages are saved per task (`.rtm/messages/<task>.jsonl`, append-only) instead of inside
  `state.json`, so a save no longer rewrites the whole history. An existing `state.json` is
  migrated on first start and kept as `state.v1-backup.json`.
- A state file that cannot be read is moved aside (`state.corrupt-…json`) and reported in the
  workbench instead of being overwritten; the last good index is kept as `state.bak.json` and
  used when the current one is damaged. Failing saves are reported too.
- The page loads the messages of the open task only; other tasks load when opened.
- Clipped tool output is no longer clipped again on every restart.

### Resuming a task

- A lead that starts without memory of a task (after a restart, after its idle process was
  released, or when taking over) is now also told what the workbench holds: the progress
  panel, open workflow steps, the shared background and an index of the other context
  sections, the files the task has changed, and its sub-sessions. Before, it only received
  summaries of what had been said.
- The turn history notes which files each turn edited.
- A sub-session woken after sleeping always gets its first request back, the files it changed,
  a one-line trail of the requests in between, and its newest exchanges in full. Before, a
  long session only got its newest messages and lost the original brief.
- The Directories button works when no task is open: it changes the directory new tasks
  start in.

### Agents

- A turn in which the agent produces nothing at all (no text, no tool call) is shown as a
  failure with a hint to check the model and login, instead of as an empty finished reply.
  The session stays usable. Delegated tasks and workflow steps fail the same way rather than
  completing with no result.
- `npm run verify:real-resume -- <agent> [model]` checks context sharing and session resume
  against a real agent.

### Access

- The workbench and its API need an access key. RTM's own launchers pass it for you; an
  address opened by hand shows where to get it. `rtm` prints the keyed address at start.
- Each agent session calls the hub with its own token, limited to the workbench tools. An
  agent can no longer change the approval mode or answer its own permission request over
  HTTP, and cannot claim to be another agent.

### Interface

- Conversation: a narrower reading column; replies are unframed text, your own messages carry a
  quiet fill.
- Fewer nested frames in the sidebar and the inspector. Empty inspector sections start folded.
- The sub-session tab strip shows only while a sub-session is open.
- Task states use one colour each across the board, the sidebar and the detail badges.
- Secondary text meets a 4.5:1 contrast ratio in every skin; the smallest labels are 12px.
- Roundtable skin: gold is kept for the primary action and for what is waiting on you; the
  board scene fades into its backdrop on wide windows.

### Internals

- Git operations for worktrees no longer block the hub while they run.
- `npm test` runs unit tests; `npm run typecheck:ui` type-checks the first browser modules.

## 0.1.0 — 2026-11-17

First public version.

### Tasks and agents

- One task, several agents: a lead agent delegates to sub-sessions through MCP tools.
- The lead is chosen when a task is created. It hands over from inside the conversation with a
  brief for its successor; `/lead <agent>` switches directly when the lead cannot.
- Queue a message while an agent is working, or interrupt it with guidance.
- Tasks span several directories, are grouped by project, and can be archived.
- Modern, Classic and Roundtable boards share task state, decision queues and acceptance.
- Archived tasks can be found by title or ID, viewed read-only, exported and restored.
  Interrupted tasks wait for an explicit continuation after restoration.

### Workflows

- Draft a DAG of sub-session steps (by hand or by the lead), review it, publish it.
- Acceptance gates: a second agent reviews a step and a rejection is sent back for rework.
- Resume a workflow that stopped part-way, retry failed steps, limit how many steps run at once.
- Save arrangements as templates.
- Shared task context with named sections, so background is written once.

### Staying up

- State is saved and restored across restarts.
- A supervisor restarts the hub after a crash and records the reason in `.rtm/crash.log`.
- Idle sub-sessions are put to sleep and wake with their history.
- Low-memory warning and automatic back-off (Windows).

### Resources

- Rules and skills of each agent are bridged to the others; items can be switched off for
  everyone or for one agent, and an agent is told when one of its own items is switched off.

### Interface

- Three skins in light and dark, Markdown with highlighting and diffs, Mermaid, progress and
  session panels, workflow flowchart, desktop notifications.
- One launcher for Windows and macOS.
- An empty workbench offers a fresh start instead of retaining the previous task.
- Roundtable workbench panels match the navy-and-gold operations room.
- Subscription cards show remaining allowance, reset times and data freshness. Claude
  supports model aliases, native OAuth usage and ReClaude's local account snapshot.

### Distribution and validation

- First GitHub Release, distributed as source with a SHA-256 checksum. Node.js 22+,
  dependency installation and a configured coding agent are required.
- Windows build, mock-agent regressions and desktop browser flows were verified.
- The macOS launcher has not been tested on a Mac. Native Claude / ReClaude model and
  quota integration has not been tested against live accounts; ReClaude quota is a local
  snapshot, and native Claude's OAuth usage endpoint may change.
