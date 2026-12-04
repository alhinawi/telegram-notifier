#!/usr/bin/env node

/**
 * Interactive Setup Wizard for Telegram Notifier
 * Configures Bot Token, Chat ID, Language, Global/Local Agent integration, and sends a test alert.
 */

const fs = require("fs");
const path = require("path");
const readline = require("readline");
const os = require("os");
const serviceManager = require("./service-manager");
const i18n = require("./i18n");
const { escapeHtml, TelegramClient } = require("./telegram-api");

const rl = readline.createInterface({
	input: process.stdin,
	output: process.stdout,
});

const ask = (query) => new Promise((resolve) => rl.question(query, resolve));

const ROOT_DIR = path.resolve(__dirname, "..");
const ENV_PATH = path.join(ROOT_DIR, ".env");

function printHeader() {
	console.log("\n========================================================");
	console.log("Telegram Notifier - Interactive 1-Liner Setup Wizard");
	console.log("Universal AI Agent Notifications & Remote Setup");
	console.log("========================================================\n");
}

function loadExistingEnv() {
	const env = {};
	const possiblePaths = [
		ENV_PATH,
		path.join(
			os.homedir(),
			".gemini",
			"config",
			"plugins",
			"telegram-notifier",
			".env",
		),
		path.join(process.cwd(), ".env"),
	];

	for (const p of possiblePaths) {
		if (fs.existsSync(p)) {
			const lines = fs.readFileSync(p, "utf8").split(/\r?\n/);
			lines.forEach((line) => {
				const trimmed = line.trim();
				if (trimmed && !trimmed.startsWith("#")) {
					const eqIdx = trimmed.indexOf("=");
					if (eqIdx !== -1) {
						const k = trimmed.slice(0, eqIdx).trim();
						const v = trimmed.slice(eqIdx + 1).trim();
						if (k && !env[k]) env[k] = v;
					}
				}
			});
		}
	}
	return env;
}

function saveEnv(envConfig, targetFile) {
	const lines = [
		"# Telegram Bot Credentials & Configuration",
		`TELEGRAM_BOT_TOKEN=${envConfig.TELEGRAM_BOT_TOKEN || ""}`,
		`TELEGRAM_CHAT_ID=${envConfig.TELEGRAM_CHAT_ID || ""}`,
		`NOTIFICATION_LANGUAGE=${envConfig.NOTIFICATION_LANGUAGE || "en"}`,
		"",
		"# Two-Way Interactive Bridge Configuration",
		`WORKSPACE_DIRS=${envConfig.WORKSPACE_DIRS || "~/workspace"}`,
		`AI_AGENT_CLI=${envConfig.AI_AGENT_CLI || "gemini"}`,
		`TASK_TIMEOUT=${envConfig.TASK_TIMEOUT || "600"}`,
		"",
	];
	fs.writeFileSync(targetFile, lines.join("\n"), "utf8");
	// The file holds a bot token: keep it readable by the owner only.
	try {
		fs.chmodSync(targetFile, 0o600);
	} catch {
		// Not supported on every filesystem (e.g. some Windows mounts)
	}
	console.log(`Saved configuration to: ${targetFile}`);
}

async function detectChatId(botToken) {
	console.log("\nAuto-detecting Telegram Chat ID...");
	console.log(
		"Please open Telegram, search for your bot, and send /start or any message.",
	);
	console.log("Waiting for your message...\n");

	const client = new TelegramClient(botToken);
	let lastError = null;

	for (let attempt = 1; attempt <= 15; attempt++) {
		try {
			const updates = await client.getUpdates(null, 0, 100);
			if (Array.isArray(updates) && updates.length > 0) {
				const latest = updates[updates.length - 1];
				const msg =
					latest.message ||
					latest.channel_post ||
					(latest.callback_query && latest.callback_query.message);
				if (msg && msg.chat && msg.chat.id) {
					console.log(
						`Message detected from ${msg.from ? `${msg.from.first_name || ""} (@${msg.from.username || "unknown"})` : "User"}!`,
					);
					console.log(`Chat ID: ${msg.chat.id}`);
					return msg.chat.id.toString();
				}
			}
		} catch (err) {
			lastError = err;
			if (/webhook/i.test(err.message || "")) {
				console.log(
					"\nThis bot has a webhook set, so Telegram refuses getUpdates.",
				);
				console.log(
					"Remove it in @BotFather (or call deleteWebhook) and try again.",
				);
				return null;
			}
		}

		process.stdout.write(
			`   [Attempt ${attempt}/15] Checking again in 3s...\r`,
		);
		await new Promise((r) => setTimeout(r, 3000));
	}

	console.log("\nCould not detect message automatically.");
	if (lastError) console.log(`   Last error: ${lastError.message}`);
	return null;
}

async function sendTestNotification(botToken, chatId, lang) {
	const client = new TelegramClient(botToken);
	const title = i18n.t("setup.test_title", lang);
	const message = i18n.t("setup.test_message", lang);

	const text = [
		`<b>[Telegram Notifier]</b> <code>Installation</code>`,
		`<b>${escapeHtml(title)}</b>`,
		`\n${escapeHtml(message)}`,
		`\n<i>${escapeHtml(new Date().toLocaleString())}</i>`,
	].join("\n");

	await client.sendMessage(chatId, text, { parse_mode: "HTML" });
	return true;
}

function copyDir(srcDir, destDir) {
	if (!fs.existsSync(srcDir)) return;
	fs.mkdirSync(destDir, { recursive: true });
	const entries = fs.readdirSync(srcDir);
	for (const entry of entries) {
		const srcPath = path.join(srcDir, entry);
		const destPath = path.join(destDir, entry);
		if (fs.statSync(srcPath).isDirectory()) {
			copyDir(srcPath, destPath);
		} else {
			fs.copyFileSync(srcPath, destPath);
		}
	}
}

function installGlobalPlugin(envConfig) {
	try {
		const homeDir = os.homedir();
		const globalPluginDir = path.join(
			homeDir,
			".gemini",
			"config",
			"plugins",
			"telegram-notifier",
		);
		fs.mkdirSync(globalPluginDir, { recursive: true });

		// Copy package metadata
		const filesToCopy = [
			"package.json",
			"plugin.json",
			"README.md",
			"LICENSE",
			".env.example",
			"SKILL.md",
		];
		filesToCopy.forEach((f) => {
			const src = path.join(ROOT_DIR, f);
			if (fs.existsSync(src))
				fs.copyFileSync(src, path.join(globalPluginDir, f));
		});

		// Copy scripts & locales
		copyDir(
			path.join(ROOT_DIR, "scripts"),
			path.join(globalPluginDir, "scripts"),
		);
		i18n.copyLocales(globalPluginDir);

		// Copy skill for plugin discovery
		const targetSkills = path.join(
			globalPluginDir,
			"skills",
			"telegram-notifier",
		);
		fs.mkdirSync(targetSkills, { recursive: true });
		const skillSrc = path.join(ROOT_DIR, "SKILL.md");
		if (fs.existsSync(skillSrc)) {
			fs.copyFileSync(skillSrc, path.join(targetSkills, "SKILL.md"));
		}

		// Save global .env
		saveEnv(envConfig, path.join(globalPluginDir, ".env"));

		console.log(`Global plugin successfully installed to: ${globalPluginDir}`);
		return true;
	} catch (err) {
		console.error(`Could not install global plugin: ${err.message}`);
		return false;
	}
}

async function main() {
	printHeader();

	const existingEnv = loadExistingEnv();

	// `npm install` runs this file via postinstall. Never block an install on a
	// wizard, and never overwrite a working configuration.
	const isPostinstall = process.argv.includes("--postinstall");
	if (isPostinstall) {
		if (existingEnv.TELEGRAM_BOT_TOKEN && existingEnv.TELEGRAM_CHAT_ID) {
			console.log(
				"[Telegram Notifier] Already configured. Skipping setup wizard.",
			);
			rl.close();
			return;
		}
		if (!process.stdin.isTTY) {
			console.log(
				"[Telegram Notifier] Installed. Run `npm run setup` in a terminal to connect your bot.",
			);
			rl.close();
			return;
		}
	}

	// If running non-interactively without TTY, skip asking for input
	if (
		!process.stdin.isTTY &&
		(!existingEnv.TELEGRAM_BOT_TOKEN ||
			existingEnv.TELEGRAM_BOT_TOKEN === "your_bot_token_here")
	) {
		console.log(
			"Non-interactive environment detected. Run in an interactive terminal to configure.",
		);
		rl.close();
		return;
	}

	// 1. Bot Token
	let botToken = existingEnv.TELEGRAM_BOT_TOKEN || "";
	if (botToken && botToken !== "your_bot_token_here") {
		const useExisting = await ask(
			`Found existing Bot Token (${botToken.slice(0, 8)}...). Use it? [Y/n]: `,
		);
		if (useExisting.trim().toLowerCase() === "n") {
			botToken = "";
		}
	}

	while (!botToken || botToken === "your_bot_token_here") {
		console.log(
			"Enter your Telegram Bot Token from @BotFather (e.g. 1234567890:ABCdefGh...):",
		);
		const input = await ask("Bot Token: ");
		botToken = input.trim();
		if (!botToken) {
			console.log("Token cannot be empty. Please enter a valid token.");
		}
	}

	if (!/^\d+:[A-Za-z0-9_-]{20,}$/.test(botToken)) {
		console.log(
			"  Note: that does not look like a BotFather token (expected 123456789:AA...). Continuing anyway.",
		);
	}

	// 2. Chat ID
	let chatId = existingEnv.TELEGRAM_CHAT_ID || "";
	console.log("\n--------------------------------------------------------");
	console.log("Telegram Chat ID Setup:");
	console.log("  [1] Auto-detect automatically via Telegram (Recommended)");
	console.log("  [2] Enter Chat ID manually");
	const chatChoice = await ask("Choose option [1/2] (Default: 1): ");

	if (chatChoice.trim() === "2") {
		const input = await ask("Enter your Telegram Chat ID: ");
		chatId = input.trim();
	} else {
		while (!chatId) {
			const detected = await detectChatId(botToken);
			if (detected) {
				chatId = detected;
				break;
			}

			console.log("\n--------------------------------------------------------");
			console.log("What would you like to do?");
			console.log("  [1] Try again (Retry auto-detection)");
			console.log("  [2] Enter Chat ID manually");
			console.log("  [3] Exit");
			const retryChoice = await ask("Choose option [1/2/3] (Default: 1): ");
			const val = retryChoice.trim() || "1";

			switch (val) {
				case "2": {
					const input = await ask("Please enter your Telegram Chat ID: ");
					chatId = input.trim();
					break;
				}
				case "3":
					console.log("\nSetup cancelled. Exiting...");
					rl.close();
					process.exit(0);
				default:
					break;
			}
		}
	}

	// 3. Language Selection
	console.log("\n--------------------------------------------------------");
	console.log("Choose Default Notification Language:");
	const availableLangs = i18n.getAvailableLanguages();
	availableLangs.forEach((l, idx) => {
		console.log(`  [${idx + 1}] ${l.nativeName} (${l.name}) [${l.code}]`);
	});
	const langChoice = await ask(
		`Choose language [1-${availableLangs.length}] (Default: 1): `,
	);

	const choiceIdx = parseInt(langChoice.trim(), 10) - 1;
	const lang =
		(availableLangs[choiceIdx] && availableLangs[choiceIdx].code) || "en";

	// 4. Two-Way Interactive Bridge Configuration
	console.log("\n--------------------------------------------------------");
	console.log("Two-Way Interactive Bridge Configuration:");
	const defaultDirs = existingEnv.WORKSPACE_DIRS || "~/workspace";
	console.log("Project Workspaces to scan (comma-separated):");
	if (lang === "ar") {
		console.log(
			"ملاحظة: كتابة المسارات تبدأ من مجلد المستخدم (~) أو المسار الكامل، مثل: ~/workspace",
		);
	} else {
		console.log(
			"Note: Paths should start from your Home directory (~) or full absolute path, e.g. ~/workspace",
		);
	}
	console.log(`   (Default: ${defaultDirs})`);
	const dirsInput = await ask("Workspace directories: ");
	const workspaceDirs = dirsInput.trim() || defaultDirs;

	const defaultAgent = existingEnv.AI_AGENT_CLI || "gemini";
	console.log(`\nAI Agent CLI tool (e.g. gemini, claude, aider):`);
	console.log(`   (Default: ${defaultAgent})`);
	const agentInput = await ask("AI Agent CLI: ");
	const aiAgentCli = agentInput.trim() || defaultAgent;

	const envConfig = {
		TELEGRAM_BOT_TOKEN: botToken,
		TELEGRAM_CHAT_ID: chatId,
		NOTIFICATION_LANGUAGE: lang,
		WORKSPACE_DIRS: workspaceDirs,
		AI_AGENT_CLI: aiAgentCli,
		TASK_TIMEOUT: existingEnv.TASK_TIMEOUT || "600",
	};

	// Always save local .env in current folder if it's the repo
	if (fs.existsSync(path.join(ROOT_DIR, "package.json"))) {
		saveEnv(envConfig, ENV_PATH);
	}

	// 5. Installation Scope (Auto Global)
	console.log("\n--------------------------------------------------------");
	console.log("Installing plugin globally for all projects & AI Agents...");
	installGlobalPlugin(envConfig);

	// 6. Test Notification
	console.log("\n--------------------------------------------------------");
	console.log("Sending a test notification to your phone...");
	try {
		await sendTestNotification(botToken, chatId, lang);
		console.log(
			"Test notification delivered successfully! Check your Telegram.",
		);
	} catch (err) {
		console.error(`Failed to send test message: ${err.message}`);
	}

	// 7. Background daemon service (explicit, not silent)
	console.log("\n--------------------------------------------------------");
	console.log("Background Daemon Service (Two-Way Interactive Bridge):");
	console.log(
		"Keeps a process running so you can send commands from Telegram, and",
	);
	console.log("registers it to start automatically when you log in.");

	const skipService = process.argv.includes("--no-service");
	let wantsService = !skipService;
	if (!skipService && !process.argv.includes("--yes")) {
		const answer = await ask(
			"Install and start the background service? [Y/n]: ",
		);
		wantsService = !["n", "no"].includes(answer.trim().toLowerCase());
	}

	if (wantsService) {
		serviceManager.installService();
	} else {
		console.log("Skipped the background service.");
		console.log("  Start it later with: npm run service:install");
		console.log("  Or run it in the foreground: npm run daemon");
	}

	console.log("\n========================================================");
	console.log(
		"Setup Complete! Your AI Agents will now notify your phone automatically.",
	);
	console.log("========================================================\n");

	rl.close();
}

main().catch((err) => {
	console.error("\nSetup error:", err);
	rl.close();
	process.exit(1);
});
