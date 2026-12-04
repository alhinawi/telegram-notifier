#!/usr/bin/env node

/**
 * Telegram Interactive Listener Daemon (Two-Way Bridge)
 * Listens for commands and prompts from your phone via Telegram Bot,
 * executes them in your active workspace using your AI CLI agent,
 * and reports the results back with interactive buttons.
 */

const fs = require("fs");
const path = require("path");
const os = require("os");
const { spawn } = require("child_process");
const { escapeMarkdown, loadEnv, TelegramClient } = require("./telegram-api");
const {
	discoverProjects,
	formatProjectsMessage,
	buildProjectsKeyboard,
	getGitBranch,
	getWorkspaceDirs,
	expandHome,
} = require("./projects");
const i18n = require("./i18n");

function getStateDir() {
	const homeDir = os.homedir();
	const homeStateDir = path.join(homeDir, ".telegram-notifier");
	try {
		if (!fs.existsSync(homeStateDir)) {
			fs.mkdirSync(homeStateDir, { recursive: true });
		}
		return homeStateDir;
	} catch {
		const localStateDir = path.resolve(__dirname, "..", ".telegram-notifier");
		if (!fs.existsSync(localStateDir)) {
			try {
				fs.mkdirSync(localStateDir, { recursive: true });
			} catch {
				// Ignore
			}
		}
		return localStateDir;
	}
}

function getStateFilePath() {
	return path.join(getStateDir(), "state.json");
}

function loadState() {
	const stateFile = getStateFilePath();
	try {
		if (fs.existsSync(stateFile)) {
			const data = JSON.parse(fs.readFileSync(stateFile, "utf8"));
			if (!Array.isArray(data.workspaceDirs)) {
				data.workspaceDirs = [];
			}
			return data;
		}
	} catch {
		// Ignore error and use default
	}
	return {
		activeWorkspace: process.cwd(),
		activeAgent: null,
		lastActivity: new Date().toISOString(),
		workspaceDirs: [],
		language: null,
	};
}

function updateEnvLanguage(newLang) {
	try {
		const envPaths = [
			path.resolve(__dirname, "..", ".env"),
			path.join(
				os.homedir(),
				".gemini",
				"config",
				"plugins",
				"telegram-notifier",
				".env",
			),
		];
		for (const envPath of envPaths) {
			if (fs.existsSync(envPath)) {
				let content = fs.readFileSync(envPath, "utf8");
				if (content.includes("NOTIFICATION_LANGUAGE=")) {
					content = content.replace(
						/NOTIFICATION_LANGUAGE=.*/g,
						`NOTIFICATION_LANGUAGE=${newLang}`,
					);
				} else {
					content += `\nNOTIFICATION_LANGUAGE=${newLang}\n`;
				}
				fs.writeFileSync(envPath, content, "utf8");
			}
		}
	} catch {
		// Ignore
	}
}

function saveState(state) {
	const stateFile = getStateFilePath();
	try {
		fs.writeFileSync(stateFile, JSON.stringify(state, null, 2), "utf8");
	} catch (err) {
		console.error("Failed to save state:", err.message);
	}
}

// Global runtime variables
let runningProcess = null;
let runningTaskInfo = null;
let isStopping = false;

function getActiveWorkspace(state) {
	if (state.activeWorkspace && fs.existsSync(state.activeWorkspace)) {
		return state.activeWorkspace;
	}
	return process.cwd();
}

/**
 * Clean & truncate output text for Telegram message limits (max 4096 chars)
 */
function formatTelegramOutput(text, maxLength = 3500, lang = "en") {
	if (!text) {
		return `_${escapeMarkdown(i18n.t("daemon.no_output", lang))}_`;
	}
	// Strip ANSI color codes
	const clean = text
		.replace(
			/[\u001b\u009b][[()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><]/g,
			"",
		)
		.trim();

	// A stray ``` in the output would close the code block early and break the
	// rest of the message.
	const safe = clean.replace(/```/g, "'''");

	if (safe.length <= maxLength) {
		return "```\n" + safe + "\n```";
	}
	const half = Math.floor(maxLength / 2) - 50;
	const note = i18n.t("daemon.output_truncated", lang);
	return (
		"```\n" +
		safe.slice(0, half) +
		`\n... ${note} ...\n` +
		safe.slice(safe.length - half) +
		"\n```"
	);
}

/**
 * Build the argv for the configured agent CLI.
 * The prompt is passed as a real argument (never through a shell) so backticks,
 * $(...) and quotes inside a Telegram message stay text and are not executed.
 */
function buildAgentCommand(agentCli, promptText) {
	const tokens = String(agentCli || "")
		.trim()
		.split(/\s+/)
		.filter(Boolean);
	const cmd = tokens[0] || "gemini";
	const leading = tokens.slice(1);

	let args;
	if (leading.length > 0) {
		// e.g. "npx agent-cli --yes"
		args = [...leading, promptText];
	} else if (["gemini", "claude", "agy"].includes(cmd)) {
		// Gemini CLI, Claude Code and Antigravity CLI (agy) take <agent> -p "prompt"
		args = ["-p", promptText];
	} else if (cmd === "aider") {
		args = ["--message", promptText];
	} else {
		args = [promptText];
	}

	if (process.platform === "win32") {
		// cmd.exe resolves .cmd shims such as claude.cmd, but it re-parses the
		// command line, so every argument has to be quoted for it.
		return {
			cmd,
			args: args.map((a) => `"${String(a).replace(/"/g, '""')}"`),
			shell: true,
			detached: false,
		};
	}

	return { cmd, args, shell: false, detached: true };
}

/**
 * Kill the agent and anything it started (npm, test runners, ...).
 */
function killTree(child, signal) {
	if (!child || !child.pid) return;
	try {
		if (process.platform !== "win32") {
			process.kill(-child.pid, signal);
			return;
		}
	} catch {
		// Fall through to a direct kill
	}
	try {
		child.kill(signal);
	} catch {
		// Process already gone
	}
}

function formatFileSize(bytes) {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

async function registerBotCommands(client, activeLang = "ar") {
	function getCommandsForLang(langCode) {
		return [
			{
				command: "projects",
				description: i18n.t("commands.projects", langCode),
			},
			{ command: "cd", description: i18n.t("commands.cd", langCode) },
			{ command: "ls", description: i18n.t("commands.ls", langCode) },
			{ command: "dirs", description: i18n.t("commands.dirs", langCode) },
			{
				command: "language",
				description: i18n.t("commands.language", langCode),
			},
			{ command: "status", description: i18n.t("commands.status", langCode) },
			{ command: "stop", description: i18n.t("commands.stop", langCode) },
			{ command: "help", description: i18n.t("commands.help", langCode) },
		];
	}

	// 1. Set default commands matching the active language
	try {
		await client.setMyCommands(getCommandsForLang(activeLang));
	} catch (e) {
		console.warn(`Could not register default commands: ${e.message}`);
	}

	// 2. Also register localized command sets for supported languages
	const supported = ["ar", "en"];
	for (const l of supported) {
		try {
			await client.setMyCommands(getCommandsForLang(l), { language_code: l });
		} catch {
			// Ignore
		}
	}
}

async function main() {
	const env = loadEnv();
	const botToken = env.TELEGRAM_BOT_TOKEN;
	const authorizedChatId = String(env.TELEGRAM_CHAT_ID || "").trim();
	const agentCli = env.AI_AGENT_CLI || "gemini";
	const parsedTimeout = parseInt(env.TASK_TIMEOUT || "600", 10);
	const taskTimeoutSec =
		Number.isFinite(parsedTimeout) && parsedTimeout > 0 ? parsedTimeout : 600;
	const lang = (
		env.LISTENER_LANGUAGE ||
		env.NOTIFICATION_LANGUAGE ||
		"ar"
	).toLowerCase();

	if (!botToken || !authorizedChatId) {
		console.error(
			"[Daemon Error] TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID must be set in .env",
		);
		process.exit(1);
	}

	const client = new TelegramClient(botToken);
	let state = loadState();

	console.log("========================================================");
	console.log("Telegram Notifier - Interactive Listener Daemon");
	console.log(`Authorized Chat ID: ${authorizedChatId}`);
	console.log(`AI Agent CLI: ${agentCli}`);
	console.log(`Active Workspace: ${getActiveWorkspace(state)}`);
	console.log(`Task Timeout: ${taskTimeoutSec}s`);
	console.log("========================================================\n");

	// Verify connection with Telegram
	try {
		const me = await client.getMe();
		console.log(`Connected as @${me.username} (${me.first_name})`);
	} catch (err) {
		console.error(`Failed to connect to Telegram API: ${err.message}`);
		process.exit(1);
	}

	// Register bot commands dynamically based on active language
	const initialLang = (
		state.language ||
		env.LISTENER_LANGUAGE ||
		env.NOTIFICATION_LANGUAGE ||
		"ar"
	).toLowerCase();
	await registerBotCommands(client, initialLang);

	// Handle SIGINT / SIGTERM
	const cleanup = () => {
		isStopping = true;
		if (runningProcess) {
			try {
				runningProcess.kill("SIGTERM");
			} catch {
				// Ignore
			}
		}
		console.log("\nTelegram Listener Daemon shutting down.");
		process.exit(0);
	};
	process.on("SIGINT", cleanup);
	process.on("SIGTERM", cleanup);

	// Send startup notification to user's phone
	try {
		const startMsg = i18n.t("daemon.startup", lang, {
			workspace: path.basename(getActiveWorkspace(state)),
			agent: agentCli,
		});

		await client.sendMessage(authorizedChatId, startMsg);
	} catch (err) {
		console.warn(`Could not send startup notification: ${err.message}`);
	}

	let offset = 0;

	// Main Long Polling Loop
	while (!isStopping) {
		try {
			const updates = await client.getUpdates(offset, 30);

			if (Array.isArray(updates) && updates.length > 0) {
				for (const update of updates) {
					offset = update.update_id + 1;

					const currentLang = (
						state.language ||
						env.LISTENER_LANGUAGE ||
						env.NOTIFICATION_LANGUAGE ||
						"ar"
					).toLowerCase();

					// Handle Callback Queries (Button Clicks)
					if (update.callback_query) {
						await handleCallbackQuery(
							client,
							update.callback_query,
							state,
							authorizedChatId,
							currentLang,
						);
					}

					// Handle Normal Messages
					if (update.message) {
						await handleMessage(
							client,
							update.message,
							state,
							authorizedChatId,
							agentCli,
							taskTimeoutSec,
							currentLang,
						);
					}
				}
			}
		} catch (err) {
			if (!isStopping) {
				console.error(`Polling error: ${err.message}`);
				await new Promise((r) => setTimeout(r, 4000));
			}
		}
	}
}

/**
 * Handle incoming text message / command
 */
async function handleMessage(
	client,
	message,
	state,
	authorizedChatId,
	agentCli,
	timeoutSec,
	lang,
) {
	const chatId = String(message.chat.id);

	// Security gate
	if (chatId !== authorizedChatId) {
		console.warn(
			`[Security Alert] Unauthorized access attempt from chat_id: ${chatId}`,
		);
		try {
			await client.sendMessage(chatId, i18n.t("daemon.unauthorized", lang));
		} catch {
			// Ignore
		}
		return;
	}

	const text = (message.text || "").trim();
	if (!text) return;

	const currentWorkspace = getActiveWorkspace(state);
	const projectName = path.basename(currentWorkspace);

	const [rawCmd, ...argParts] = text.split(/\s+/);
	const cmd = (rawCmd || "").toLowerCase().split("@")[0];
	const arg = argParts
		.join(" ")
		.trim()
		.replace(/^["']|["']$/g, "");

	// Command Routing
	if (cmd === "/start" || cmd === "/help") {
		const welcome = i18n.t("daemon.help", lang, {
			project: projectName,
			path: currentWorkspace,
			agent: agentCli,
		});

		await client.sendMessage(chatId, welcome);
		return;
	}

	if (cmd === "/projects" || cmd === "/recent") {
		const projects = discoverProjects(8);
		const msgText = formatProjectsMessage(projects, currentWorkspace, lang);
		const keyboard = buildProjectsKeyboard(projects, currentWorkspace);
		await client.sendMessageWithButtons(chatId, msgText, keyboard);
		return;
	}

	// Change or view active project workspace directory: /cd or /workspace or /project
	if (cmd === "/cd" || cmd === "/workspace" || cmd === "/project") {
		if (!arg) {
			const msg = i18n.t("daemon.cd_current_workspace", lang, {
				path: currentWorkspace,
			});
			await client.sendMessage(chatId, msg);
			return;
		}

		let targetPath = null;
		const directResolved = path.resolve(expandHome(arg));

		try {
			if (
				fs.existsSync(directResolved) &&
				fs.statSync(directResolved).isDirectory()
			) {
				targetPath = directResolved;
			}
		} catch {
			// Ignore
		}

		if (!targetPath) {
			const relResolved = path.resolve(currentWorkspace, expandHome(arg));
			try {
				if (
					fs.existsSync(relResolved) &&
					fs.statSync(relResolved).isDirectory()
				) {
					targetPath = relResolved;
				}
			} catch {
				// Ignore
			}
		}

		if (!targetPath) {
			const allProjects = discoverProjects(50);
			const match = allProjects.find(
				(p) =>
					p.name.toLowerCase() === arg.toLowerCase() ||
					path.basename(p.path).toLowerCase() === arg.toLowerCase(),
			);
			if (match) {
				targetPath = match.path;
			}
		}

		if (targetPath) {
			state.activeWorkspace = targetPath;
			state.lastActivity = new Date().toISOString();
			saveState(state);

			const targetName = path.basename(targetPath);
			const branch = getGitBranch(targetPath);
			const branchInfo = branch ? ` \`[${branch}]\`` : "";
			const confirmMsg = i18n.t("daemon.switched_workspace", lang, {
				name: targetName,
				branch: branchInfo,
				path: targetPath,
			});
			await client.sendMessage(chatId, confirmMsg);
		} else {
			const notFoundMsg = i18n.t("daemon.cd_not_found", lang, { path: arg });
			await client.sendMessage(chatId, notFoundMsg);
		}
		return;
	}

	// View scanned workspace directories: /dirs or /workspaces
	if (cmd === "/dirs" || cmd === "/workspaces") {
		const roots = getWorkspaceDirs();
		const formattedDirs =
			roots.length > 0
				? roots.map((d, i) => `${i + 1}. \`${d}\``).join("\n")
				: "_لا توجد مجلدات_";

		const msg = i18n.t("daemon.dirs_title", lang, {
			dirs: formattedDirs,
			active: currentWorkspace,
		});
		await client.sendMessage(chatId, msg);
		return;
	}

	// Change or view language: /language or /lang
	if (cmd === "/language" || cmd === "/lang") {
		const available = i18n.getAvailableLanguages();
		const keyboard = available.map((l) => [
			{
				text: `${l.nativeName} (${l.name})${lang === l.code ? " (*)" : ""}`,
				callback_data: `lang:${l.code}`,
			},
		]);

		const msg = i18n.t("daemon.language_title", lang);
		await client.sendMessageWithButtons(chatId, msg, keyboard);
		return;
	}

	// List files and directories: /ls or /list
	if (cmd === "/ls" || cmd === "/list") {
		let targetDir = currentWorkspace;
		if (arg) {
			const direct = path.resolve(expandHome(arg));
			if (fs.existsSync(direct) && fs.statSync(direct).isDirectory()) {
				targetDir = direct;
			} else {
				const rel = path.resolve(currentWorkspace, expandHome(arg));
				if (fs.existsSync(rel) && fs.statSync(rel).isDirectory()) {
					targetDir = rel;
				} else {
					await client.sendMessage(
						chatId,
						i18n.t("daemon.ls_not_found", lang, { path: arg }),
					);
					return;
				}
			}
		}

		try {
			const entries = fs.readdirSync(targetDir, { withFileTypes: true });
			if (entries.length === 0) {
				await client.sendMessage(
					chatId,
					i18n.t("daemon.ls_empty", lang, { path: targetDir }),
				);
				return;
			}

			const dirs = [];
			const files = [];

			for (const entry of entries) {
				if (entry.name === ".git") continue;
				if (entry.isDirectory()) {
					dirs.push(entry.name + "/");
				} else {
					let sizeStr = "";
					try {
						const stats = fs.statSync(path.join(targetDir, entry.name));
						sizeStr = ` (${formatFileSize(stats.size)})`;
					} catch {
						// Ignore size error
					}
					files.push(`${entry.name}${sizeStr}`);
				}
			}

			dirs.sort((a, b) => a.localeCompare(b));
			files.sort((a, b) => a.localeCompare(b));

			const lines = [i18n.t("daemon.ls_title", lang, { path: targetDir }), ""];

			if (dirs.length > 0) {
				lines.push(
					i18n.t("daemon.ls_dirs_header", lang, { count: dirs.length }),
				);
				dirs.slice(0, 30).forEach((d) => lines.push(`• \`${d}\``));
				if (dirs.length > 30) lines.push(`_... (+${dirs.length - 30})_`);
				lines.push("");
			}

			if (files.length > 0) {
				lines.push(
					i18n.t("daemon.ls_files_header", lang, { count: files.length }),
				);
				files.slice(0, 40).forEach((f) => lines.push(`• \`${f}\``));
				if (files.length > 40) lines.push(`_... (+${files.length - 40})_`);
			}

			await client.sendMessage(chatId, lines.join("\n"));
		} catch (err) {
			await client.sendMessage(
				chatId,
				`Error reading directory: ${err.message}`,
			);
		}
		return;
	}

	if (cmd === "/status") {
		const branch = getGitBranch(currentWorkspace);
		const statusMsg = [
			i18n.t("daemon.status_title", lang),
			i18n.t("daemon.status_active_project", lang, { project: projectName }),
			i18n.t("daemon.status_branch", lang, { branch: branch || "None" }),
			i18n.t("daemon.status_workspace", lang, { path: currentWorkspace }),
			i18n.t("daemon.status_agent", lang, { agent: agentCli }),
			runningProcess
				? i18n.t("daemon.status_task_running", lang)
				: i18n.t("daemon.status_task_idle", lang),
			runningTaskInfo
				? i18n.t("daemon.status_task_label", lang, {
						prompt: runningTaskInfo.prompt,
					})
				: "",
		]
			.filter(Boolean)
			.join("\n");

		await client.sendMessage(chatId, statusMsg);
		return;
	}

	if (cmd === "/stop") {
		if (runningProcess) {
			try {
				runningProcess.kill("SIGTERM");
			} catch {
				// Ignore
			}
			await client.sendMessage(chatId, i18n.t("daemon.stop_initiated", lang));
		} else {
			await client.sendMessage(chatId, i18n.t("daemon.stop_idle", lang));
		}
		return;
	}

	// Handle Regular Prompt Execution
	if (cmd.startsWith("/")) {
		// An unknown command should not be forwarded to the agent as a prompt.
		await client.sendMessage(
			chatId,
			i18n.t("daemon.unknown_command", lang, {
				command: escapeMarkdown(rawCmd || ""),
			}),
		);
		return;
	}

	if (runningProcess) {
		await client.sendMessage(
			chatId,
			i18n.t("daemon.task_already_running", lang),
		);
		return;
	}

	await executePrompt(
		client,
		text,
		currentWorkspace,
		agentCli,
		timeoutSec,
		chatId,
		lang,
	);
}

/**
 * Handle button clicks (Callback Queries)
 */
async function handleCallbackQuery(
	client,
	callbackQuery,
	state,
	authorizedChatId,
	lang,
) {
	const chatId = String(callbackQuery.message.chat.id);
	const data = callbackQuery.data || "";
	const queryId = callbackQuery.id;

	// Old messages and inline-mode callbacks can arrive without a chat.
	if (!callbackQuery.message || !callbackQuery.message.chat) {
		try {
			await client.answerCallbackQuery(queryId);
		} catch {
			// Nothing else to do
		}
		return;
	}

	if (chatId !== authorizedChatId) return;

	// 1. Project selection: proj:<index>
	if (data.startsWith("proj:")) {
		const index = parseInt(data.replace("proj:", ""), 10);
		const projects = discoverProjects(8);
		const selected = projects[index];

		if (selected) {
			state.activeWorkspace = selected.path;
			state.lastActivity = new Date().toISOString();
			saveState(state);

			await client.answerCallbackQuery(
				queryId,
				i18n.t("daemon.selected_project_alert", lang, { name: selected.name }),
			);

			const branch = selected.branch ? ` \`[${selected.branch}]\`` : "";
			const confirmMsg = i18n.t("daemon.switched_workspace", lang, {
				name: selected.name,
				branch: branch,
				path: selected.path,
			});

			await client.sendMessage(chatId, confirmMsg);
		} else {
			await client.answerCallbackQuery(
				queryId,
				i18n.t("daemon.project_not_found_alert", lang),
			);
		}
		return;
	}

	// 2. Interactive approvals: approve:<id> or reject:<id>
	if (data.startsWith("approval:")) {
		const parts = data.split(":");
		const action = parts[1]; // 'approve' or 'reject'
		const approvalId = parts[2];

		const isApprove = action === "approve";
		await client.answerCallbackQuery(
			queryId,
			isApprove
				? i18n.t("buttons.approve_alert", lang)
				: i18n.t("buttons.reject_alert", lang),
		);

		const actionText = isApprove
			? i18n.t("daemon.approval_confirmed", lang)
			: i18n.t("daemon.rejection_confirmed", lang);

		await client.sendMessage(chatId, actionText);
		return;
	}

	// 3. Language selection: lang:<lang_code>
	if (data.startsWith("lang:")) {
		const newLang = data.replace("lang:", "").trim();
		state.language = newLang;
		state.lastActivity = new Date().toISOString();
		saveState(state);
		updateEnvLanguage(newLang);

		// Dynamically update Telegram bot commands menu for the newly selected language
		await registerBotCommands(client, newLang);

		await client.answerCallbackQuery(
			queryId,
			i18n.t("daemon.language_switched_alert", newLang),
		);

		// Update original message keyboard if message ID is available
		if (callbackQuery.message && callbackQuery.message.message_id) {
			const available = i18n.getAvailableLanguages();
			const keyboard = available.map((l) => [
				{
					text: `${l.nativeName} (${l.name})${newLang === l.code ? " (*)" : ""}`,
					callback_data: `lang:${l.code}`,
				},
			]);
			const updatedTitle = i18n.t("daemon.language_title", newLang);
			try {
				await client.editMessageText(
					chatId,
					callbackQuery.message.message_id,
					updatedTitle,
					{
						reply_markup: { inline_keyboard: keyboard },
					},
				);
			} catch {
				// Ignore if editing message fails
			}
		}

		const confirmMsg = i18n.t("daemon.language_switched", newLang);
		await client.sendMessage(chatId, confirmMsg);
		return;
	}

	await client.answerCallbackQuery(queryId);
}

/**
 * Execute prompt with configured AI CLI Agent
 */
async function executePrompt(
	client,
	promptText,
	workspacePath,
	agentCli,
	timeoutSec,
	chatId,
	lang,
) {
	const projectName = path.basename(workspacePath);

	// Send "Task Started" acknowledgement
	const promptPreview =
		promptText.slice(0, 150) + (promptText.length > 150 ? "..." : "");
	const startMsg = i18n.t("daemon.task_starting", lang, {
		project: projectName,
		prompt: promptPreview,
		agent: agentCli,
	});

	await client.sendMessage(chatId, startMsg);

	runningTaskInfo = {
		prompt: promptText,
		workspace: workspacePath,
		startTime: Date.now(),
	};

	let stdoutData = "";
	let stderrData = "";

	const { cmd, args, shell, detached } = buildAgentCommand(
		agentCli,
		promptText,
	);

	// Ensure PATH contains user and package manager binary paths (~/.local/bin, /opt/homebrew/bin, etc.)
	const homeDir = os.homedir();
	const extraPaths = [
		path.join(homeDir, ".local", "bin"),
		"/opt/homebrew/bin",
		"/opt/homebrew/sbin",
		"/usr/local/bin",
		"/usr/bin",
		"/bin",
		"/usr/sbin",
		"/sbin",
	];
	const enrichedPath = Array.from(
		new Set([...(process.env.PATH || "").split(":"), ...extraPaths]),
	)
		.filter(Boolean)
		.join(":");

	console.log(`[Executing] ${cmd} in ${workspacePath}`);

	const startedAt = Date.now();
	let timeoutTimer = null;
	let killTimer = null;

	try {
		runningProcess = spawn(cmd, args, {
			cwd: workspacePath,
			shell,
			detached,
			// stdin is closed so the CLI agent never sits waiting for input
			stdio: ["ignore", "pipe", "pipe"],
			env: {
				...process.env,
				PATH: enrichedPath,
				TELEGRAM_ACTIVE_WORKSPACE: workspacePath,
			},
		});

		timeoutTimer = setTimeout(() => {
			if (!runningProcess) return;
			console.warn(`[Timeout] Task exceeded ${timeoutSec}s, terminating.`);
			killTree(runningProcess, "SIGTERM");
			killTimer = setTimeout(() => {
				if (runningProcess) {
					console.warn("[Timeout] Agent ignored SIGTERM, sending SIGKILL.");
					killTree(runningProcess, "SIGKILL");
				}
			}, 5000);
		}, timeoutSec * 1000);

		runningProcess.stdout.on("data", (d) => {
			stdoutData += d.toString();
		});

		runningProcess.stderr.on("data", (d) => {
			stderrData += d.toString();
		});

		runningProcess.on("close", async (code) => {
			clearTimeout(timeoutTimer);
			clearTimeout(killTimer);
			const durationSec = Math.round((Date.now() - startedAt) / 1000);
			runningProcess = null;
			runningTaskInfo = null;

			console.log(
				`[Task Closed] Exit code: ${code}, Duration: ${durationSec}s`,
			);

			if (
				code === 127 ||
				(stderrData && stderrData.includes("command not found"))
			) {
				const notFoundHelp = i18n.t("daemon.command_not_found_help", lang, {
					cmd: escapeMarkdown(cmd),
				});
				const resultMsg = `*${escapeMarkdown(cmd)}: command not found*\n\`${escapeMarkdown(projectName)}\`\n\n${notFoundHelp}`;
				await client.sendMessage(chatId, resultMsg);
				return;
			}

			if (code === 0) {
				const successTitle = i18n.t("daemon.task_finished_success", lang, {
					duration: durationSec,
				});
				const formattedOutput = formatTelegramOutput(
					stdoutData || stderrData,
					3500,
					lang,
				);
				const resultMsg = `${successTitle}\n\`${escapeMarkdown(projectName)}\`\n\n${formattedOutput}`;
				await client.sendMessage(chatId, resultMsg);
			} else {
				const failTitle = i18n.t("daemon.task_finished_error", lang, {
					code: code,
					duration: durationSec,
				});
				const errorContent =
					stderrData ||
					stdoutData ||
					"Process terminated or command not found.";
				const formattedOutput = formatTelegramOutput(errorContent, 3500, lang);
				const resultMsg = `${failTitle}\n\`${escapeMarkdown(projectName)}\`\n\n${formattedOutput}`;
				await client.sendMessage(chatId, resultMsg);
			}
		});

		runningProcess.on("error", async (err) => {
			clearTimeout(timeoutTimer);
			clearTimeout(killTimer);
			runningProcess = null;
			runningTaskInfo = null;

			console.error(`[Process Error]: ${err.message}`);
			const errTitle = i18n.t("daemon.spawn_failed_title", lang);
			const errHelp = i18n.t("daemon.spawn_failed_help", lang, {
				agent: escapeMarkdown(agentCli),
			});
			const errMsg = `${errTitle}\n\n${escapeMarkdown(err.message)}\n${errHelp}`;
			await client.sendMessage(chatId, errMsg);
		});
	} catch (err) {
		runningProcess = null;
		runningTaskInfo = null;
		console.error(`[Execution Exception]: ${err.message}`);
		await client.sendMessage(
			chatId,
			`Exception: ${escapeMarkdown(err.message)}`,
		);
	}
}

if (require.main === module) {
	main().catch((err) => {
		console.error("Fatal daemon error:", err);
		process.exit(1);
	});
}

module.exports = {
	main,
	formatTelegramOutput,
};
