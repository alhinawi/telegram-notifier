const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const { createMockTelegram, waitFor } = require("./mock-telegram");

const ROOT = path.join(__dirname, "..");
const NOTIFY = path.join(ROOT, "scripts", "notify.js");

function runNotify(args, env) {
	return new Promise((resolve) => {
		const child = spawn(process.execPath, [NOTIFY, ...args], {
			cwd: ROOT,
			env: {
				PATH: process.env.PATH,
				HOME: fs.mkdtempSync(path.join(os.tmpdir(), "tg-notify-")),
				...env,
			},
		});
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (d) => (stdout += d));
		child.stderr.on("data", (d) => (stderr += d));
		child.on("close", (code) => resolve({ code, stdout, stderr }));
	});
}

test("dry run prints the payload without a token and without sending", async () => {
	const result = await runNotify(
		[
			"--dry-run",
			"--type=task_finished",
			"--message=Fixed a_b config in *main* <test>",
			"--project=my_proj",
		],
		{},
	);

	assert.strictEqual(result.code, 0, result.stderr);
	const payload = JSON.parse(result.stdout.slice(result.stdout.indexOf("{")));
	assert.strictEqual(payload.parse_mode, "HTML");
	assert.match(payload.text, /<code>my_proj<\/code>/);
	// Dynamic text must be escaped so Telegram cannot fail on _ * < >
	assert.match(payload.text, /a_b config in \*main\* &lt;test&gt;/);
	assert.ok(!payload.reply_markup);
});

test("missing configuration fails with an actionable message", async () => {
	const result = await runNotify(["--type=task_finished", "--message=hi"], {});
	assert.strictEqual(result.code, 1);
	assert.match(result.stderr, /Not configured/);
	assert.match(result.stderr, /npm run setup/);
});

test("sends an HTML message to the configured chat", async () => {
	const mock = createMockTelegram();
	const base = await mock.start();
	try {
		const result = await runNotify(
			["--type=error", "--message=Build failed: a_b <boom>", "--project=demo"],
			{
				TELEGRAM_API_BASE: base,
				TELEGRAM_BOT_TOKEN: "123456:test-token",
				TELEGRAM_CHAT_ID: "777",
				NOTIFICATION_LANGUAGE: "en",
			},
		);

		assert.strictEqual(result.code, 0, result.stderr);
		const sent = mock.callsFor("sendMessage");
		assert.strictEqual(sent.length, 1);
		assert.strictEqual(sent[0].payload.chat_id, "777");
		assert.strictEqual(sent[0].payload.parse_mode, "HTML");
		assert.match(sent[0].payload.text, /Error Occurred/);
		assert.match(sent[0].payload.text, /a_b &lt;boom&gt;/);
	} finally {
		await mock.stop();
	}
});

test("approval_required attaches approve/reject buttons", async () => {
	const mock = createMockTelegram();
	const base = await mock.start();
	try {
		const result = await runNotify(
			[
				"--type=approval_required",
				"--message=Deploy to prod?",
				"--project=demo",
			],
			{
				TELEGRAM_API_BASE: base,
				TELEGRAM_BOT_TOKEN: "123456:test-token",
				TELEGRAM_CHAT_ID: "777",
				NOTIFICATION_LANGUAGE: "en",
			},
		);

		assert.strictEqual(result.code, 0, result.stderr);
		const sent = mock.callsFor("sendMessage");
		assert.strictEqual(sent.length, 1);
		const keyboard = sent[0].payload.reply_markup.inline_keyboard;
		assert.strictEqual(keyboard[0][0].text, "Approve");
		assert.match(keyboard[0][0].callback_data, /^approval:approve:/);
		assert.match(keyboard[0][1].callback_data, /^approval:reject:/);
	} finally {
		await mock.stop();
	}
});

test("--no-buttons suppresses the approval keyboard", async () => {
	const mock = createMockTelegram();
	const base = await mock.start();
	try {
		const result = await runNotify(
			[
				"--type=approval_required",
				"--message=Deploy?",
				"--no-buttons",
				"--project=demo",
			],
			{
				TELEGRAM_API_BASE: base,
				TELEGRAM_BOT_TOKEN: "123456:test-token",
				TELEGRAM_CHAT_ID: "777",
				NOTIFICATION_LANGUAGE: "en",
			},
		);
		assert.strictEqual(result.code, 0, result.stderr);
		assert.ok(!mock.callsFor("sendMessage")[0].payload.reply_markup);
	} finally {
		await mock.stop();
	}
});

test("a rejected token exits non-zero with a hint", async () => {
	const mock = createMockTelegram();
	const base = await mock.start();
	mock.failNext("sendMessage", {
		status: 401,
		description: "Unauthorized",
		times: 5,
	});
	try {
		const result = await runNotify(
			["--type=task_finished", "--message=hi", "--project=demo"],
			{
				TELEGRAM_API_BASE: base,
				TELEGRAM_BOT_TOKEN: "123456:wrong",
				TELEGRAM_CHAT_ID: "777",
				NOTIFICATION_LANGUAGE: "en",
			},
		);
		assert.strictEqual(result.code, 1);
		assert.match(result.stderr, /token was rejected/i);
	} finally {
		await mock.stop();
	}
});

test("resends without formatting when Telegram rejects the entities", async () => {
	const mock = createMockTelegram();
	const base = await mock.start();
	mock.failNext("sendMessage", {
		status: 400,
		description: "Bad Request: can't parse entities: Can't find end tag",
		times: 1,
	});
	try {
		const result = await runNotify(
			["--type=task_finished", "--message=weird_text", "--project=demo"],
			{
				TELEGRAM_API_BASE: base,
				TELEGRAM_BOT_TOKEN: "123456:test-token",
				TELEGRAM_CHAT_ID: "777",
				NOTIFICATION_LANGUAGE: "en",
			},
		);
		assert.strictEqual(result.code, 0, result.stderr);
		const sent = mock.callsFor("sendMessage");
		assert.strictEqual(sent.length, 2);
		assert.strictEqual(sent[0].payload.parse_mode, "HTML");
		assert.strictEqual(sent[1].payload.parse_mode, undefined);
	} finally {
		await mock.stop();
	}
});

test("arabic locale is used when the language is ar", async () => {
	const mock = createMockTelegram();
	const base = await mock.start();
	try {
		const result = await runNotify(
			["--type=task_finished", "--message=done", "--project=demo", "--lang=ar"],
			{
				TELEGRAM_API_BASE: base,
				TELEGRAM_BOT_TOKEN: "123456:test-token",
				TELEGRAM_CHAT_ID: "777",
			},
		);
		assert.strictEqual(result.code, 0, result.stderr);
		assert.match(mock.callsFor("sendMessage")[0].payload.text, /اكتملت/);
	} finally {
		await mock.stop();
	}
});
