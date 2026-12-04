/**
 * Telegram API Client (Zero-Dependency)
 * Uses native Node.js http/https modules.
 */

const http = require("http");
const https = require("https");
const fs = require("fs");
const path = require("path");
const os = require("os");

const DEFAULT_API_BASE = "https://api.telegram.org";
const DEFAULT_TIMEOUT_MS = 20000;

/**
 * Strip matching single or double quotes from a .env value.
 * A token copied from docs often arrives as TELEGRAM_BOT_TOKEN="123:abc",
 * which would otherwise be sent to Telegram with the quotes and fail with 401.
 */
function stripQuotes(value) {
	const v = String(value == null ? "" : value).trim();
	if (
		v.length >= 2 &&
		((v.startsWith('"') && v.endsWith('"')) ||
			(v.startsWith("'") && v.endsWith("'")))
	) {
		return v.slice(1, -1);
	}
	return v;
}

/**
 * Helper to find and load .env file across potential locations
 */
function loadEnv(extraPaths = []) {
	const env = { ...process.env };
	const homeDir = os.homedir();
	const possiblePaths = [
		path.resolve(process.cwd(), ".env"),
		path.resolve(__dirname, "..", ".env"),
		path.join(
			homeDir,
			".gemini",
			"config",
			"plugins",
			"telegram-notifier",
			".env",
		),
		...extraPaths,
	];

	for (const envPath of possiblePaths) {
		if (fs.existsSync(envPath)) {
			try {
				const content = fs.readFileSync(envPath, "utf8");
				content.split(/\r?\n/).forEach((line) => {
					const trimmed = line.trim();
					if (trimmed && !trimmed.startsWith("#")) {
						const eqIdx = trimmed.indexOf("=");
						if (eqIdx !== -1) {
							const key = trimmed.slice(0, eqIdx).trim();
							const value = stripQuotes(trimmed.slice(eqIdx + 1));
							if (key && !env[key]) {
								env[key] = value;
							}
						}
					}
				});
			} catch {
				// Continue to next path
			}
		}
	}
	return env;
}

/**
 * Base URL of the Bot API. Override with TELEGRAM_API_BASE to talk to a
 * self-hosted Bot API server or a local mock during tests.
 */
function getApiBase(env) {
	const raw = stripQuotes(
		(env && env.TELEGRAM_API_BASE) || process.env.TELEGRAM_API_BASE || "",
	);
	return (raw || DEFAULT_API_BASE).replace(/\/+$/, "");
}

function escapeHtml(value) {
	return String(value == null ? "" : value)
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;");
}

/**
 * Escape the characters that legacy Markdown treats as formatting, so user
 * content (file names, prompts, error text) cannot break entity parsing.
 */
function escapeMarkdown(value) {
	return String(value == null ? "" : value).replace(/([_*`[\]])/g, "\\$1");
}

function postJson(urlString, payload, timeoutMs) {
	return new Promise((resolve, reject) => {
		let url;
		try {
			url = new URL(urlString);
		} catch (err) {
			return reject(err);
		}

		const lib = url.protocol === "http:" ? http : https;
		const body = JSON.stringify(payload);

		const req = lib.request(
			{
				protocol: url.protocol,
				hostname: url.hostname,
				port: url.port || (url.protocol === "http:" ? 80 : 443),
				path: `${url.pathname}${url.search}`,
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					"Content-Length": Buffer.byteLength(body),
				},
			},
			(res) => {
				let data = "";
				res.setEncoding("utf8");
				res.on("data", (chunk) => {
					data += chunk;
				});
				res.on("end", () => {
					let parsed;
					try {
						parsed = JSON.parse(data);
					} catch {
						const err = new Error(
							`Unexpected response from Telegram (HTTP ${res.statusCode}): ${data.slice(0, 120)}`,
						);
						err.code = res.statusCode;
						return reject(err);
					}
					if (parsed.ok) return resolve(parsed.result);
					const err = new Error(
						parsed.description || `Telegram API error: ${res.statusCode}`,
					);
					err.code = parsed.error_code || res.statusCode;
					if (parsed.parameters && parsed.parameters.retry_after) {
						err.retryAfter = parsed.parameters.retry_after;
					}
					reject(err);
				});
			},
		);

		req.setTimeout(timeoutMs, () => {
			const err = new Error(
				`Request to Telegram timed out after ${timeoutMs}ms`,
			);
			err.code = "ETIMEDOUT";
			req.destroy(err);
		});

		req.on("error", reject);
		req.write(body);
		req.end();
	});
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function isParseError(err) {
	return /can't parse entities|can't find end of|unsupported start tag|unmatched end tag/i.test(
		(err && err.message) || "",
	);
}

class TelegramClient {
	constructor(token, options = {}) {
		this.token = token;
		this.base = (options.base || getApiBase()).replace(/\/+$/, "");
		this.timeoutMs =
			options.timeoutMs ||
			parseInt(process.env.TELEGRAM_API_TIMEOUT_MS || "", 10) ||
			DEFAULT_TIMEOUT_MS;
		this.maxRetries = options.maxRetries === undefined ? 2 : options.maxRetries;
	}

	async request(apiMethod, payload = {}) {
		if (!this.token) {
			throw new Error("TELEGRAM_BOT_TOKEN is not configured");
		}

		const url = `${this.base}/bot${this.token}/${apiMethod}`;
		// A long poll holds the connection open for `timeout` seconds, so the
		// socket timeout has to be longer than the poll itself.
		const longPollMs =
			payload && payload.timeout ? (payload.timeout + 15) * 1000 : 0;
		const timeoutMs = Math.max(this.timeoutMs, longPollMs);

		let attempt = 0;
		for (;;) {
			try {
				return await postJson(url, payload, timeoutMs);
			} catch (err) {
				const code = err && err.code;
				const retryable =
					code === "ETIMEDOUT" ||
					code === "ECONNRESET" ||
					code === "ECONNREFUSED" ||
					code === "ENOTFOUND" ||
					code === "EAI_AGAIN" ||
					code === 429 ||
					(typeof code === "number" && code >= 500);

				if (!retryable || attempt >= this.maxRetries) throw err;
				attempt += 1;
				await sleep(err.retryAfter ? err.retryAfter * 1000 : 500 * attempt);
			}
		}
	}

	getMe() {
		return this.request("getMe");
	}

	getUpdates(
		offset = null,
		timeout = 30,
		limit = 100,
		allowedUpdates = ["message", "callback_query"],
	) {
		const payload = { timeout, limit, allowed_updates: allowedUpdates };
		if (offset !== null) payload.offset = offset;
		return this.request("getUpdates", payload);
	}

	async sendMessage(chatId, text, options = {}) {
		const parseMode =
			options.parse_mode !== undefined ? options.parse_mode : "Markdown";
		const payload = {
			chat_id: chatId,
			text: text,
			parse_mode: parseMode,
			disable_web_page_preview: options.disable_web_page_preview ?? true,
			...options,
		};

		try {
			return await this.request("sendMessage", payload);
		} catch (err) {
			// Never lose a notification because of a stray underscore or bracket:
			// resend the same text once without formatting.
			if (parseMode && isParseError(err)) {
				const plain = { ...payload };
				delete plain.parse_mode;
				return this.request("sendMessage", plain);
			}
			throw err;
		}
	}

	sendMessageWithButtons(chatId, text, inlineKeyboard = [], options = {}) {
		return this.sendMessage(chatId, text, {
			...options,
			reply_markup: {
				inline_keyboard: inlineKeyboard,
			},
		});
	}

	async editMessageText(chatId, messageId, text, options = {}) {
		const parseMode =
			options.parse_mode !== undefined ? options.parse_mode : "Markdown";
		const payload = {
			chat_id: chatId,
			message_id: messageId,
			text: text,
			parse_mode: parseMode,
			disable_web_page_preview: options.disable_web_page_preview ?? true,
			...options,
		};

		try {
			return await this.request("editMessageText", payload);
		} catch (err) {
			if (parseMode && isParseError(err)) {
				const plain = { ...payload };
				delete plain.parse_mode;
				return this.request("editMessageText", plain);
			}
			throw err;
		}
	}

	answerCallbackQuery(callbackQueryId, text = "", showAlert = false) {
		const payload = {
			callback_query_id: callbackQueryId,
			text: text,
			show_alert: showAlert,
		};
		return this.request("answerCallbackQuery", payload);
	}

	setMyCommands(commands = [], options = {}) {
		return this.request("setMyCommands", { commands, ...options });
	}

	deleteWebhook() {
		return this.request("deleteWebhook", {});
	}
}

module.exports = {
	DEFAULT_API_BASE,
	escapeHtml,
	escapeMarkdown,
	getApiBase,
	loadEnv,
	stripQuotes,
	TelegramClient,
};
