#!/usr/bin/env node

/**
 * Auto-detects your personal Telegram Chat ID from recent messages sent to your bot,
 * and updates .env automatically.
 */

const fs = require("fs");
const path = require("path");
const { loadEnv, TelegramClient } = require("./telegram-api");

const envPath = (() => {
	const candidates = [
		path.resolve(process.cwd(), ".env"),
		path.resolve(__dirname, "..", ".env"),
	];
	return candidates.find((p) => fs.existsSync(p)) || candidates[1];
})();

function getBotToken() {
	if (process.env.TELEGRAM_BOT_TOKEN) return process.env.TELEGRAM_BOT_TOKEN;
	if (fs.existsSync(envPath)) {
		const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
		for (const line of lines) {
			const trimmed = line.trim();
			if (trimmed.startsWith("TELEGRAM_BOT_TOKEN=")) {
				return trimmed.substring("TELEGRAM_BOT_TOKEN=".length).trim();
			}
		}
	}
	return null;
}

/**
 * Replace only real `KEY=value` lines, so a commented example line such as
 * `# TELEGRAM_CHAT_ID=123` is never rewritten.
 */
function setEnvValue(content, key, value) {
	const lines = content.split(/\r?\n/);
	let replaced = false;
	const next = lines.map((line) => {
		if (new RegExp(`^\\s*${key}=`).test(line)) {
			replaced = true;
			return `${key}=${value}`;
		}
		return line;
	});
	if (!replaced) {
		next.push(`${key}=${value}`);
	}
	return next.join("\n");
}

async function main() {
	const env = loadEnv();
	const botToken = getBotToken() || env.TELEGRAM_BOT_TOKEN;
	if (!botToken || botToken === "your_bot_token_here") {
		console.error(
			"[Telegram Notifier] TELEGRAM_BOT_TOKEN is missing or set to placeholder in .env",
		);
		console.error("Please open .env and set TELEGRAM_BOT_TOKEN first.");
		process.exit(1);
	}

	console.log("Fetching latest updates from Telegram Bot API...");

	const client = new TelegramClient(botToken);
	let updates;
	try {
		updates = await client.getUpdates(null, 0, 100);
	} catch (err) {
		console.error(`[Telegram Notifier] Telegram API error: ${err.message}`);
		if (/webhook/i.test(err.message || "")) {
			console.error(
				"This bot has a webhook configured, so Telegram refuses getUpdates.",
			);
			console.error(
				"Remove the webhook in @BotFather, then run this command again.",
			);
		}
		if (/unauthorized/i.test(err.message || "")) {
			console.error(
				"The bot token was rejected. Copy it again from @BotFather.",
			);
		}
		process.exit(1);
	}

	if (!Array.isArray(updates) || updates.length === 0) {
		console.log("No recent messages found yet.");
		console.log(
			"Please open Telegram, search for your bot, send /start or any message, then re-run:",
		);
		console.log("   npm run detect-chat-id");
		process.exit(2);
	}

	const latest = updates[updates.length - 1];
	const msg =
		latest.message ||
		latest.channel_post ||
		(latest.callback_query && latest.callback_query.message);
	if (!msg || !msg.chat || !msg.chat.id) {
		console.error("Could not find a chat ID in the latest update.");
		process.exit(1);
	}

	const chatId = msg.chat.id.toString();
	const sender = msg.from
		? `${msg.from.first_name || ""} (@${msg.from.username || "unknown"})`
		: "User";
	console.log(`Detected message from ${sender}!`);
	console.log(`Chat ID: ${chatId}`);

	const content = fs.existsSync(envPath)
		? fs.readFileSync(envPath, "utf8")
		: "";
	fs.writeFileSync(
		envPath,
		setEnvValue(content, "TELEGRAM_CHAT_ID", chatId),
		"utf8",
	);
	// The file holds the bot token: keep it readable by the owner only.
	try {
		fs.chmodSync(envPath, 0o600);
	} catch {
		// Not supported on every filesystem
	}
	console.log(`Successfully updated TELEGRAM_CHAT_ID in ${envPath}`);
}

main().catch((err) => {
	console.error("Error processing updates:", err.message);
	process.exit(1);
});
