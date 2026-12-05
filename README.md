<div align="center">

# telegram-notifier

### Skills • Coding Agents • Two-Way Control Bridge • Remote Dev

Universal **Telegram notification & interactive control bridge** for coding agents:
real-time alerts on your phone whenever tasks finish, human approvals with interactive
buttons, plus **two-way control** to execute prompts, switch workspaces, and stop tasks
directly from your smartphone.

[![npm](https://img.shields.io/badge/install-npx%20skills%20add-CB3837?style=for-the-badge&logo=npm&logoColor=white)](https://github.com/alhinawi/telegram-notifier)
[![Node.js](https://img.shields.io/badge/Node.js-18%2B-339933?style=for-the-badge&logo=nodedotjs&logoColor=white)](https://nodejs.org)
[![Telegram](https://img.shields.io/badge/Telegram-Bot%20API-26A5E4?style=for-the-badge&logo=telegram&logoColor=white)](https://core.telegram.org/bots)
[![License](https://img.shields.io/badge/License-MIT-green.svg?style=for-the-badge)](LICENSE)

[![Listed on Origin Tech](https://img.shields.io/badge/Listed%20on-Origin%20Tech-6C47FF?style=for-the-badge)](https://origintech.live/products/telegram-notifier)

</div>

```mermaid
sequenceDiagram
    autonumber
    actor User as You (Telegram)
    participant Bot as Listener Daemon (Background Service)
    participant Agent as Coding Agent (Claude / Aider / ...)

    User->>Bot: /projects
    Bot->>User: Displays Recent Projects with Inline Buttons
    User->>Bot: Taps project button (Switch Workspace)
    Bot->>User: Switched to selected project
    User->>Bot: Sends prompt: "Fix the login authentication bug"
    Bot->>User: "Starting task in project..."
    Bot->>Agent: Runs CLI agent in active workspace
    Agent->>Agent: Executes code / runs tests
    Agent->>Bot: Completes task with output
    Bot->>User: Result notification: "Task Finished Successfully"
```

---

## Requirements

- **Node.js 18+**
- A Telegram bot token from [@BotFather](https://t.me/BotFather) (free, takes a minute)
- One message to your new bot, so Telegram lets it reply to you

## Quick Start

Install the skill for your coding agents (Claude Code, Cursor, Antigravity, Windsurf):

```bash
npx skills add alhinawi/telegram-notifier
```

Then run the setup wizard from the folder the skill was installed into:

```bash
cd .claude/skills/telegram-notifier   # or wherever the CLI copied it
npm run setup
```

The wizard walks you through:

1. Your bot token, then auto-detecting your chat ID (send your bot any message when it asks).
2. Workspace folders to scan for recent projects (`WORKSPACE_DIRS`).
3. Your preferred agent CLI (`claude`, `gemini`, `aider`, ...).
4. Optionally installing the background daemon (`launchd` on macOS, `systemd` on Linux, Startup on Windows).

Prefer to do it by hand? Copy `.env.example` to `.env`, fill in the token, then run
`npm run detect-chat-id` to fill in the chat ID.

To check it works without sending anything:

```bash
node scripts/notify.js --dry-run --type=task_finished --message="hello"
```

---

## How to Update

```bash
npx skills update
```

---

## Two-Way Interactive Bridge

With the interactive daemon running, your Telegram Bot becomes a full two-way command center:

### Telegram Commands

| Command            | Action                                                                                   |
| ------------------ | ---------------------------------------------------------------------------------------- |
| `/projects`        | Displays your most recently edited projects with inline buttons to switch workspace      |
| `/cd <path/name>`  | Switch active project directory directly (supports `~`, relative paths, or project name) |
| `/ls [path]`       | List files and directories inside the active workspace project                           |
| `/dirs`            | View scanned workspace roots and active directory                                        |
| `/language`        | Switch notification and bot language via clickable interactive list                      |
| `/status`          | Shows daemon health, active project, git branch, and running task status                 |
| `/stop`            | Aborts the currently executing task on your machine                                      |
| `/help`            | Shows command guide and instructions                                                     |
| _Any text message_ | Executed immediately as a prompt by your coding agent inside the active workspace        |

### Interactive Approval Buttons

`--type=approval_required` sends the message with two inline buttons:

- **Approve / موافقة وتأكيد**
- **Reject / إلغاء ورفض**

The listener daemon answers the tap and posts the decision back into the chat, so the
answer lands where both you and your agent can see it. One honest caveat: the decision
is a chat message, not a signal injected into the running process. If a task has to
branch on your answer, have it read the chat (or ask you in the foreground) rather than
blocking on the button.

---

## Background Daemon Service Management

The daemon can run in the foreground or as a persistent system background service:

```bash
# Foreground run (useful for testing)
npm run daemon

# Install as background service (auto-starts on system boot)
npm run service:install

# Check background service status and logs
npm run service:status

# Stop and uninstall background service
npm run service:uninstall

# Restart background service
npm run service:restart
```

### Supported Operating Systems

- **macOS**: user `launchd` agent in `~/Library/LaunchAgents/com.telegram-notifier.daemon.plist`
- **Linux**: user `systemd` unit in `~/.config/systemd/user/telegram-notifier.service`
- **Windows**: startup launcher in `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup`

---

## Language Options & Presets

Configure the language in `.env` (`NOTIFICATION_LANGUAGE=en|ar`) or pass `--lang` per call:

| Event Type                 | English (`en`)      | Arabic (`ar`)           |
| -------------------------- | ------------------- | ----------------------- |
| `--type=task_finished`     | `Task Finished`     | `اكتملت المهمة بنجاح`   |
| `--type=approval_required` | `Approval Required` | `مطلوب مراجعة وتأكيد`   |
| `--type=error`             | `Error Occurred`    | `حدث خطأ أثناء التنفيذ` |

---

## How Agents Trigger Notifications

### 1. Installed via Skills CLI (Recommended)

When installed via `npx skills add alhinawi/telegram-notifier`, your coding agent
(Cursor, Claude Code, Antigravity, Windsurf) automatically discovers the skill from
`SKILL.md` and triggers notifications without manual configuration.

### 2. Claude Code

Install via `npx skills add alhinawi/telegram-notifier -a claude-code` or instruct in `CLAUDE.md`:

```markdown
When completing any task, needing human approval, or encountering an error:
Execute `node /path/to/telegram-notifier/scripts/notify.js --type="task_finished" --message="Summary of changes"`
```

### 3. Cursor & Windsurf

Install via `npx skills add alhinawi/telegram-notifier` or add to `.cursorrules` / `.windsurfrules`:

```markdown
When completing any task, needing human approval, or encountering an error:
Execute `node /path/to/telegram-notifier/scripts/notify.js --type=task_finished`
```

### 4. One-Click Prompt

Give this prompt to your coding agent to install and configure everything automatically:

```text
Please install and configure the telegram-notifier skill by running `npx skills add alhinawi/telegram-notifier` (or via https://github.com/alhinawi/telegram-notifier). Follow the setup instructions to configure the bot token and chat ID, and make sure to automatically trigger a Telegram notification whenever you finish a task, need my approval, or encounter an error.
```

---

## Remote Desktop & Mobile Control Guide (التحكم في الكمبيوتر من الموبايل)

### Option 1: Parsec (Recommended for Android / PC / Mac)

[Parsec](https://parsec.app/) is a free, ultra-low latency, 60 FPS remote desktop application. It lets you control your PC from your smartphone with zero perceived lag and full desktop interactivity.

#### A. PC Host Setup (Desktop / Workstation)

1. Download and install **Parsec** from [parsec.app](https://parsec.app/).
2. Create a free account and log in.
3. In **Settings -> Host**, ensure **Hosting** is set to `Enabled`.
4. Keep Parsec running in the background.

#### B. Mobile App Setup (Android)

1. Download **Parsec** from Google Play Store.
2. Log in with the **same account** used on your PC.
3. Under **Computers**, tap **Connect** to mirror your PC screen with touch/mouse controls!

---

### Option 2: TeamViewer (Recommended for iPhone / iOS Users)

For iPhone (iOS) users, [TeamViewer](https://www.teamviewer.com/) provides a smooth, reliable remote desktop experience:

#### A. PC Host Setup

1. Download and install **TeamViewer Remote** from [teamviewer.com](https://www.teamviewer.com/).
2. Create a free account and log in.
3. Enable **Easy Access** under Security Settings to connect without typing a password every time.

#### B. iPhone (iOS) App Setup

1. Download **TeamViewer Remote Control** from the [App Store](https://apps.apple.com/app/teamviewer-remote-control/id692035811).
2. Log in with the same account and tap on your PC under **My Devices** to connect instantly!

---

## Security

- **One chat only.** The daemon compares every incoming message's chat ID against
  `TELEGRAM_CHAT_ID`, ignores everything else, and replies "Unauthorized" to the sender.
- **No shell.** A prompt from Telegram is passed to your agent CLI as a single argument,
  never through a shell, so backticks, `$(...)` and quotes stay text.
- **Token stays local.** It lives in `.env`, written with owner-only permissions (`0600`)
  by the setup wizard, and it is only ever sent to `api.telegram.org`.
- **You own the daemon.** It is an ordinary user-level service: `npm run service:status`
  shows it, `npm run service:uninstall` removes it.
- **Never commit `.env`.** `.gitignore` already covers it.
- A bot token controls a bot, not your computer: anyone holding it can send messages as
  the bot. If it leaks, revoke it in @BotFather with `/revoke`.

---

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `Unauthorized` when sending | Token is wrong or revoked. Copy it again from @BotFather. |
| `chat not found` | You never messaged the bot, or `TELEGRAM_CHAT_ID` is wrong. Open the bot, press Start, then `npm run detect-chat-id`. |
| `Conflict: can't use getUpdates while webhook is active` | This bot has a webhook set. Delete it in @BotFather, then try again. |
| Daemon exits saying the token must be set | The service runs from a different folder than your `.env`. Check `npm run service:status` and the log in `~/.telegram-notifier/logs/`. |
| Messages get no reply | `npm run service:status`, then read `~/.telegram-notifier/logs/daemon.err.log`. |

---

## Testing

No credentials needed: the suite runs the notifier and the daemon against a local mock
of the Telegram Bot API.

```bash
npm test
```

---

## Featured on Origin Tech

Listed in the [Origin Tech](https://origintech.live/products/telegram-notifier) directory of AI
developer tools: reviewed, live since December 4, 2026.

---

## License

This project is open-source and available under the [MIT License](LICENSE).

---

<div align="center">

Made with care by **Mohamed Alhinawi**

</div>
