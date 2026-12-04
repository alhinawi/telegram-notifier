#!/usr/bin/env node

/**
 * Universal Telegram Notifier Script
 * Sends formatted Telegram alerts when:
 * 1. A task finishes
 * 2. User approval is required (with optional interactive buttons)
 * 3. An error occurs
 *
 * Works with any AI Agent, CLI tool, or automated pipeline.
 */

const fs = require("fs");
const path = require("path");
const os = require("os");
const { escapeHtml, loadEnv, TelegramClient } = require("./telegram-api");

// Parse command line arguments
// Usage: node notify.js --type=[task_finished|approval_required|error] --title="Title" --message="Details" --project="Project Name" --lang="en|ar" --buttons --dry-run
const args = process.argv.slice(2);
const params = {};

for (let i = 0; i < args.length; i++) {
	const arg = args[i];
	if (arg.startsWith("--")) {
		const eqIdx = arg.indexOf("=");
		if (eqIdx !== -1) {
			const key = arg.slice(2, eqIdx);
			const val = arg.slice(eqIdx + 1);
			params[key] = val;
		} else if (i + 1 < args.length && !args[i + 1].startsWith("--")) {
			const key = arg.slice(2);
			params[key] = args[i + 1];
			i++;
		} else {
			params[arg.slice(2)] = true;
		}
	}
}

const isTruthy = (value) =>
	value === true ||
	(typeof value === "string" &&
		!["false", "0", "no", "off"].includes(value.trim().toLowerCase()));

const DRY_RUN = isTruthy(params["dry-run"]);

const env = loadEnv();
const BOT_TOKEN = env.TELEGRAM_BOT_TOKEN;
const CHAT_ID = env.TELEGRAM_CHAT_ID;

if (!DRY_RUN && (!BOT_TOKEN || !CHAT_ID)) {
	console.error(
		"[Telegram Notifier] Not configured: TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID are missing.",
	);
	console.error(
		"  1. Create a bot with @BotFather on Telegram and copy the token.",
	);
	console.error("  2. Run the setup wizard:  npm run setup");
	console.error(
		"     (or set both values in .env / your environment variables)",
	);
	console.error(
		"  Tip: `node scripts/notify.js --dry-run ...` prints the message without sending.",
	);
	process.exit(1);
}

function getSavedLanguage() {
	try {
		const stateFile = path.join(
			os.homedir(),
			".telegram-notifier",
			"state.json",
		);
		if (fs.existsSync(stateFile)) {
			const data = JSON.parse(fs.readFileSync(stateFile, "utf8"));
			if (data && data.language) return data.language;
		}
	} catch {
		// Ignore
	}
	return null;
}

const rawType = String(params.type || "info").toLowerCase();
const savedLang = getSavedLanguage();
const lang = String(
	params.lang || env.NOTIFICATION_LANGUAGE || savedLang || "en",
).toLowerCase();

const i18n = require("./i18n");
const locale = i18n.getLocale(lang);
const events = locale.events || {};
const buttons = locale.buttons || {};

// Normalize event type key
let normalizedKey = "info";
if (
	[
		"finish",
		"task_finish",
		"task_finished",
		"task_complete",
		"task_completed",
		"success",
		"done",
	].includes(rawType)
) {
	normalizedKey = "task_finished";
} else if (
	[
		"approval",
		"approval_required",
		"approval_needed",
		"feedback",
		"prompt",
		"ask",
	].includes(rawType)
) {
	normalizedKey = "approval_required";
} else if (
	["error", "failed", "exception", "failure", "bug"].includes(rawType)
) {
	normalizedKey = "error";
}

const config = events[normalizedKey] ||
	events.info || { title: "Notification", emoji: "", label: "Notification" };
const headerEmoji = config.emoji ? `${config.emoji} ` : "";
const eventLabel = config.label;
const title = params.title || config.title;
const message = params.message || params.text || "";
const project = params.project || path.basename(process.cwd()) || "Project";

const now = new Date().toLocaleString();

// Construct message text using HTML formatting. Every dynamic value is escaped,
// so a message containing _, *, ` or < > still renders instead of failing with
// "can't parse entities".
const telegramText = [
	`${headerEmoji}<b>[${escapeHtml(eventLabel)}]</b> <code>${escapeHtml(project)}</code>`,
	`<b>${escapeHtml(title)}</b>`,
	message ? `\n${escapeHtml(message)}` : "",
	`\n<i>${escapeHtml(now)}</i>`,
].join("\n");

// Optional Interactive Buttons for Approvals
let inlineKeyboard = null;
const shouldAddButtons =
	isTruthy(params.buttons) ||
	(normalizedKey === "approval_required" && !isTruthy(params["no-buttons"]));

if (shouldAddButtons) {
	const approvalId = Date.now().toString(36);
	inlineKeyboard = [
		[
			{
				text: buttons.approve || "Approve",
				callback_data: `approval:approve:${approvalId}`,
			},
			{
				text: buttons.reject || "Reject",
				callback_data: `approval:reject:${approvalId}`,
			},
		],
	];
}

const payload = {
	chat_id: CHAT_ID || "<TELEGRAM_CHAT_ID>",
	text: telegramText,
	parse_mode: "HTML",
	disable_web_page_preview: true,
};
if (inlineKeyboard) {
	payload.reply_markup = { inline_keyboard: inlineKeyboard };
}

/**
 * Turn the most common Telegram failures into something a stranger can act on.
 */
function hintForError(err) {
	const text = String((err && err.message) || "").toLowerCase();
	if (text.includes("unauthorized")) {
		return "The bot token was rejected. Check TELEGRAM_BOT_TOKEN or re-run `npm run setup`.";
	}
	if (text.includes("chat not found")) {
		return "TELEGRAM_CHAT_ID is wrong, or you have never messaged the bot. Open your bot in Telegram, press Start, then run `npm run detect-chat-id`.";
	}
	if (text.includes("bot was blocked")) {
		return "That account has blocked the bot. Unblock it in Telegram and try again.";
	}
	if (text.includes("can't parse entities")) {
		return "Telegram rejected the message formatting. Re-run with `--dry-run` to inspect the text.";
	}
	if (
		text.includes("etimedout") ||
		text.includes("enotfound") ||
		text.includes("econnrefused") ||
		text.includes("timed out")
	) {
		return "Could not reach the Telegram API. Check your internet connection or proxy settings.";
	}
	return null;
}

async function send() {
	if (DRY_RUN) {
		console.log("[Telegram Notifier] Dry run - nothing was sent. Payload:");
		console.log(JSON.stringify(payload, null, 2));
		process.exit(0);
	}

	const client = new TelegramClient(BOT_TOKEN);
	try {
		if (inlineKeyboard) {
			await client.sendMessageWithButtons(
				CHAT_ID,
				telegramText,
				inlineKeyboard,
				{ parse_mode: "HTML" },
			);
		} else {
			await client.sendMessage(CHAT_ID, telegramText, {
				parse_mode: "HTML",
			});
		}
		console.log(
			`[Telegram Notifier] Notification sent successfully (${eventLabel}).`,
		);
		process.exit(0);
	} catch (err) {
		console.error(
			`[Telegram Notifier] Failed to send notification: ${err.message}`,
		);
		const hint = hintForError(err);
		if (hint) console.error(`  ${hint}`);
		process.exit(1);
	}
}

send();
